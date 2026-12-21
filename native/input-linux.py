#!/usr/bin/env python3
"""Scoped Linux AT-SPI application targeting helper for PC Use.

Protocol:
- Stdin: single JSON object (bounded).
- Stdout: single JSON object (result or {"error": "..."}).
- Never performs global pointer/keyboard injection or shell execution.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
from collections import deque
from typing import Any

MAX_STDIN_BYTES = 64 * 1024
MAX_OUTPUT_BYTES = 256 * 1024
MAX_APPS = 128
MAX_INSTALLED = 500
MAX_DEPTH = 16
MAX_VISITED = 1500
MAX_ELEMENTS = 200
MAX_NAME_LEN = 200
MAX_TEXT_LEN = 4096

HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
ALLOWED_KEYS = {
    "list": frozenset({"action"}),
    "inspect": frozenset({"action", "appId"}),
    "click": frozenset({"action", "appId", "elementId"}),
    "type": frozenset({"action", "appId", "elementId", "text"}),
}


def sha256_hex(parts: list[Any]) -> str:
    payload = json.dumps(parts, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def clamp_str(value: Any, max_len: int = MAX_NAME_LEN) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = " ".join(value.split())
    if len(cleaned) > max_len:
        return cleaned[:max_len]
    return cleaned


def read_proc_identity(pid: int, proc_root: str = "/proc") -> tuple[str, str] | None:
    """Return (start_time, real_exe_path) for pid, or None if unreadable."""
    if not isinstance(pid, int) or pid <= 0:
        return None
    stat_path = os.path.join(proc_root, str(pid), "stat")
    exe_path = os.path.join(proc_root, str(pid), "exe")
    try:
        with open(stat_path, "r", encoding="utf-8", errors="strict") as fh:
            raw = fh.read(4096)
    except OSError:
        return None

    rparen = raw.rfind(")")
    if rparen < 0:
        return None
    rest = raw[rparen + 1 :].strip().split()
    # Field 1=pid, 2=(comm), 3=state (rest[0]), ..., 22=starttime (rest[19]).
    if len(rest) <= 19:
        return None
    start_time = rest[19]
    if not start_time.isdigit():
        return None

    try:
        real_exe = os.path.realpath(exe_path)
    except OSError:
        return None
    if not real_exe or real_exe == exe_path:
        # Must resolve to an actual executable target.
        if not os.path.islink(exe_path):
            return None
    return (start_time, real_exe)


def extract_app_bus_and_pid(node: Any) -> tuple[int | None, str | None]:
    pid = None
    bus_name = None

    try:
        raw_pid = node.get_process_id()
        if isinstance(raw_pid, int) and raw_pid > 0:
            pid = raw_pid
    except Exception:
        pass

    # get_application() returns a root Accessible. Its .app holds the bus identity.
    app_obj = getattr(node, "app", None)
    if app_obj is not None:
        if pid is None:
            raw_pid = getattr(app_obj, "pid", None)
            if isinstance(raw_pid, int) and raw_pid > 0:
                pid = raw_pid
        raw_bus = getattr(app_obj, "bus_name", None)
        if isinstance(raw_bus, str) and raw_bus.strip():
            bus_name = raw_bus.strip()

    if bus_name is None:
        raw_bus = getattr(node, "bus_name", None)
        if isinstance(raw_bus, str) and raw_bus.strip():
            bus_name = raw_bus.strip()

    return (pid, bus_name)


def accessible_name(node: Any) -> str:
    try:
        return clamp_str(node.get_name() if hasattr(node, "get_name") else node.name)
    except Exception:
        return ""


def compute_app_identity(
    app_node: Any, bus_id: str, proc_root: str = "/proc"
) -> dict[str, Any] | None:
    if not isinstance(bus_id, str) or not bus_id.strip():
        return None
    pid, bus_name = extract_app_bus_and_pid(app_node)
    if pid is None or not bus_name:
        return None
    proc_info = read_proc_identity(pid, proc_root=proc_root)
    if proc_info is None:
        return None
    start_time, exe_path = proc_info
    app_id = sha256_hex([bus_id.strip(), pid, start_time, exe_path, bus_name])
    name = accessible_name(app_node)
    return {
        "id": app_id,
        "name": name,
        "pid": pid,
        "start_time": start_time,
        "exe_path": exe_path,
        "bus_name": bus_name,
        "bus_id": bus_id.strip(),
        "node": app_node,
    }


def compute_element_id(app_id: str, obj_path: str, role: str, name: str) -> str:
    return sha256_hex([app_id, obj_path, role, name])


def get_node_path(node: Any) -> str | None:
    p = getattr(node, "path", None)
    if isinstance(p, str) and p.strip():
        return p.strip()
    return None


def get_node_role(node: Any) -> str:
    try:
        r = node.get_role_name()
        if isinstance(r, str):
            return clamp_str(r.lower(), 80)
    except Exception:
        pass
    return ""


def get_action_interface(node: Any) -> Any:
    for getter in ("get_action_iface", "get_action"):
        fn = getattr(node, getter, None)
        if callable(fn):
            try:
                iface = fn()
                if iface is not None:
                    return iface
            except Exception:
                pass
    return None


def find_direct_click_action(node: Any) -> tuple[Any, int] | None:
    iface = get_action_interface(node)
    if iface is None:
        return None
    try:
        count = int(iface.get_n_actions())
    except Exception:
        return None
    if count <= 0:
        return None
    for idx in range(min(count, 32)):
        try:
            action_name = iface.get_action_name(idx)
        except Exception:
            continue
        if isinstance(action_name, str) and action_name.strip().lower() in ("click", "press"):
            return (iface, idx)
    return None


def get_editable_interface(node: Any) -> Any:
    for getter in ("get_editable_text_iface", "get_editable_text"):
        fn = getattr(node, getter, None)
        if callable(fn):
            try:
                iface = fn()
                if iface is not None:
                    return iface
            except Exception:
                pass
    return None


def is_protected_or_password(node: Any, role: str, states: set[str]) -> bool:
    role_norm = role.lower().replace("-", " ").replace("_", " ")
    if "password" in role_norm or "secret" in role_norm:
        return True
    if "protected" in states:
        return True
    fn_attrs = getattr(node, "get_attributes", None)
    if callable(fn_attrs):
        try:
            attrs = fn_attrs() or {}
            if isinstance(attrs, dict):
                for k, v in attrs.items():
                    ks = str(k).lower()
                    vs = str(v).lower()
                    if ks in ("input-purpose", "type", "purpose") and "password" in vs:
                        return True
        except Exception:
            pass
    return False


def is_node_editable(node: Any, role: str, states: set[str]) -> bool:
    if is_protected_or_password(node, role, states):
        return False
    if get_editable_interface(node) is None:
        return False
    if "editable" not in states or "read_only" in states:
        return False
    return True


def verify_node_belongs_to_app(
    node: Any, expected: dict[str, Any], proc_root: str = "/proc"
) -> bool:
    pid, bus_name = extract_app_bus_and_pid(node)
    if pid != expected["pid"] or bus_name != expected["bus_name"]:
        return False
    proc_info = read_proc_identity(pid, proc_root=proc_root)
    if proc_info is None:
        return False
    start_time, exe_path = proc_info
    return start_time == expected["start_time"] and exe_path == expected["exe_path"]


class LiveAtspiBackend:
    """Real Linux AT-SPI + Gio backend using PyGObject."""

    def __init__(self) -> None:
        try:
            import gi

            gi.require_version("Atspi", "2.0")
            from gi.repository import Atspi, Gio
        except Exception as exc:
            raise RuntimeError(f"PyGObject AT-SPI is unavailable: {exc}") from exc

        self._Atspi = Atspi
        self._Gio = Gio
        self._bus_id: str | None = None

    def get_bus_id(self) -> str:
        if self._bus_id:
            return self._bus_id
        Gio = self._Gio
        a11y_addr = None
        try:
            session_bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
            res = session_bus.call_sync(
                "org.a11y.Bus",
                "/org/a11y/bus",
                "org.a11y.Bus",
                "GetAddress",
                None,
                None,
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            )
            if res is not None and res.n_children() > 0:
                a11y_addr = str(res.get_child_value(0).get_string())
        except Exception:
            a11y_addr = None

        if not a11y_addr:
            raise RuntimeError("AT-SPI accessibility bus is unavailable.")

        try:
            conn = Gio.DBusConnection.new_for_address_sync(
                a11y_addr,
                Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT
                | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
                None,
                None,
            )
            res = conn.call_sync(
                "org.freedesktop.DBus",
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "GetId",
                None,
                None,
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            )
            bus_id = str(res.get_child_value(0).get_string()).strip()
        except Exception as exc:
            raise RuntimeError(f"Could not query AT-SPI bus ID: {exc}") from exc

        if not bus_id:
            raise RuntimeError("AT-SPI bus returned an empty bus ID.")
        self._bus_id = bus_id
        return bus_id

    def get_running_apps(self) -> list[Any]:
        desktop = self._Atspi.get_desktop(0)
        if desktop is None:
            return []
        apps = []
        try:
            count = int(desktop.get_child_count())
        except Exception:
            return []
        for idx in range(min(max(count, 0), MAX_APPS)):
            try:
                child = desktop.get_child_at_index(idx)
                if child is not None:
                    apps.append(child)
            except Exception:
                continue
        return apps

    def get_installed_apps(self) -> list[str]:
        names: list[str] = []
        try:
            for info in self._Gio.AppInfo.get_all():
                try:
                    if hasattr(info, "should_show") and not info.should_show():
                        continue
                    name = info.get_display_name() or info.get_name()
                    if isinstance(name, str) and name.strip():
                        names.append(name.strip())
                except Exception:
                    continue
        except Exception:
            return []
        return names

    def node_states(self, node: Any) -> set[str]:
        states: set[str] = set()
        try:
            ss = node.get_state_set()
            if ss is None:
                return states
            st = self._Atspi.StateType
            for attr, label in (
                ("EDITABLE", "editable"),
                ("READ_ONLY", "read_only"),
                ("PROTECTED", "protected"),
                ("SENSITIVE", "sensitive"),
                ("ENABLED", "enabled"),
            ):
                enum_val = getattr(st, attr, None)
                if enum_val is not None and ss.contains(enum_val):
                    states.add(label)
        except Exception:
            pass
        return states


def validate_request(req: Any) -> str | None:
    if not isinstance(req, dict):
        return "Request must be a JSON object."
    action = req.get("action")
    if not isinstance(action, str) or action not in ALLOWED_KEYS:
        return f"Unsupported action: {action!r}"
    extra = set(req.keys()) - ALLOWED_KEYS[action]
    if extra:
        return f"Unexpected request fields: {', '.join(sorted(extra))}"

    if action in ("inspect", "click", "type"):
        app_id = req.get("appId")
        if not isinstance(app_id, str) or not HEX64_RE.match(app_id):
            return "Invalid appId."

    if action in ("click", "type"):
        elem_id = req.get("elementId")
        if not isinstance(elem_id, str) or not HEX64_RE.match(elem_id):
            return "Invalid elementId."

    if action == "type":
        text = req.get("text")
        if not isinstance(text, str):
            return "Invalid text: expected string."
        if len(text) > MAX_TEXT_LEN:
            return f"Text exceeds maximum length ({MAX_TEXT_LEN})."
        if "\x00" in text:
            return "Invalid text: NUL characters are not allowed."

    return None


def resolve_bound_app(
    app_id: str, backend: Any, proc_root: str = "/proc"
) -> dict[str, Any] | None:
    bus_id = backend.get_bus_id()
    for app_node in backend.get_running_apps()[:MAX_APPS]:
        ident = compute_app_identity(app_node, bus_id, proc_root=proc_root)
        if ident is not None and ident["id"] == app_id:
            return ident
    return None


def traverse_elements(
    app_ident: dict[str, Any], backend: Any, target_element_id: str | None = None
) -> list[tuple[dict[str, Any], Any, set[str]]]:
    app_id = app_ident["id"]
    root = app_ident["node"]
    queue: deque[tuple[Any, int]] = deque([(root, 0)])
    seen_paths: set[str] = set()
    visited = 0
    results: list[tuple[dict[str, Any], Any, set[str]]] = []

    while queue and visited < MAX_VISITED:
        node, depth = queue.popleft()
        visited += 1

        pid, bus_name = extract_app_bus_and_pid(node)
        if pid != app_ident["pid"] or bus_name != app_ident["bus_name"]:
            continue
        obj_path = get_node_path(node)
        seen_key = obj_path or f"pyid:{id(node)}"
        if seen_key in seen_paths:
            continue
        seen_paths.add(seen_key)

        if depth > 0 and obj_path:
            role = get_node_role(node)
            name = accessible_name(node)
            states = backend.node_states(node)
            if is_protected_or_password(node, role, states):
                continue
            clickable = find_direct_click_action(node) is not None
            editable = is_node_editable(node, role, states)
            elem_id = compute_element_id(app_id, obj_path, role, name)
            entry = {
                "id": elem_id,
                "role": role,
                "name": name,
                "clickable": clickable,
                "editable": editable,
            }
            if target_element_id is not None:
                if elem_id == target_element_id:
                    return [(entry, node, states)]
            else:
                if clickable or editable or name:
                    results.append((entry, node, states))
                    if len(results) >= MAX_ELEMENTS:
                        break

        if depth >= MAX_DEPTH:
            continue

        try:
            count = int(node.get_child_count())
        except Exception:
            count = 0
        for idx in range(min(max(count, 0), MAX_VISITED - visited - len(queue))):
            try:
                child = node.get_child_at_index(idx)
                if child is not None:
                    queue.append((child, depth + 1))
            except Exception:
                continue

    return results


def handle_request(
    req: Any, backend: Any = None, proc_root: str = "/proc"
) -> dict[str, Any]:
    err = validate_request(req)
    if err:
        return {"error": err}

    try:
        active_backend = backend if backend is not None else LiveAtspiBackend()
        action = req["action"]

        if action == "list":
            bus_id = active_backend.get_bus_id()
            apps = []
            seen_ids: set[str] = set()
            for app_node in active_backend.get_running_apps()[:MAX_APPS]:
                ident = compute_app_identity(app_node, bus_id, proc_root=proc_root)
                if ident is None or ident["id"] in seen_ids:
                    continue
                seen_ids.add(ident["id"])
                apps.append({"id": ident["id"], "name": ident["name"], "pid": ident["pid"]})

            raw_installed = active_backend.get_installed_apps()
            installed_set = {
                clamp_str(n, MAX_NAME_LEN)
                for n in raw_installed
                if isinstance(n, str) and n.strip()
            }
            installed = sorted(n for n in installed_set if n)[:MAX_INSTALLED]
            return {"apps": apps, "installed": installed}

        app_ident = resolve_bound_app(req["appId"], active_backend, proc_root=proc_root)
        if app_ident is None:
            return {"error": "Target application not found or stale."}

        if action == "inspect":
            found = traverse_elements(app_ident, active_backend)
            return {"elements": [entry for entry, _node, _states in found]}

        matches = traverse_elements(app_ident, active_backend, target_element_id=req["elementId"])
        if not matches:
            return {"error": "Target element not found or stale."}

        entry, node, states = matches[0]
        if not verify_node_belongs_to_app(node, app_ident, proc_root=proc_root):
            return {"error": "Target element process or bus no longer matches bound application."}

        if action == "click":
            act = find_direct_click_action(node)
            if act is None:
                return {"error": "Element does not support direct click or press action."}
            iface, idx = act
            if not iface.do_action(idx):
                return {"error": "Element click action failed."}
            return {"ok": True}

        if action == "type":
            if is_protected_or_password(node, entry["role"], states):
                return {"error": "Typing into password or protected fields is not allowed."}
            editable_iface = get_editable_interface(node)
            if editable_iface is None or "editable" not in states or "read_only" in states:
                return {"error": "Element is not editable via EditableText."}
            if not editable_iface.set_text_contents(req["text"]):
                return {"error": "Failed to set text contents."}
            return {"ok": True}

        return {"error": f"Unsupported action: {action!r}"}
    except Exception as exc:
        return {"error": clamp_str(str(exc) or "AT-SPI operation failed.", 300)}


def main() -> int:
    try:
        raw = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
    except Exception:
        sys.stdout.write(json.dumps({"error": "Failed to read request."}) + "\n")
        return 0

    if len(raw) > MAX_STDIN_BYTES:
        sys.stdout.write(json.dumps({"error": "Request exceeds maximum size."}) + "\n")
        return 0

    try:
        req = json.loads(raw.decode("utf-8"))
    except Exception:
        sys.stdout.write(json.dumps({"error": "Invalid JSON request."}) + "\n")
        return 0

    result = handle_request(req)
    encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_OUTPUT_BYTES:
        encoded = json.dumps({"error": "Response exceeds maximum output size."})
    sys.stdout.write(encoded + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
