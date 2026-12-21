# Desktop safety

## Approaches
Existing automatic or ask-first desktop input grants could remain active with a warning, be permanently disabled, or require one new choice. The owner chose one new choice so upgrades are safe and people can still use their desktop tools.

## Behavior
Block legacy input before sharing can start. Show affected connections in the desktop UI. The owner may turn off input or explicitly restore the prior rules. Preserve unrelated permissions. Remember the choice across restarts. Trusted sessions cannot override pending review.

Register a system-wide emergency pause shortcut when supported. Show registration status and keep Pause sharing available. The shortcut cancels tracked input and requests, clears temporary trust and stops the temporary tunnel. The regular pause button keeps the link available for pairing. Test interrupted drags and missing shortcut support. A pause cannot undo input already sent.

## Boundary
System-wide injection cannot enforce app isolation through a window focus check. Only enable restricted actions through a backend that targets the chosen app directly. Block unsupported actions without falling back to global input. Browser sessions stay isolated. This change does not sandbox other tools.
