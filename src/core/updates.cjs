'use strict'

const DEFAULT_REPO = 'Fayed99/PC_Use'

function newerVersion(latest, current) {
  const parse = v => String(v || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0)
  const a = parse(latest)
  const b = parse(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true
    if ((a[i] || 0) < (b[i] || 0)) return false
  }
  return false
}

function pickAsset(assets = [], platform = process.platform) {
  const matchers = platform === 'win32'
    ? [/\.exe$/i]
    : platform === 'darwin'
      ? [/\.dmg$/i, /mac.*\.zip$/i]
      : [/\.AppImage$/i, /\.deb$/i, /\.pacman$/i]
  for (const rx of matchers) {
    const found = assets.find(a => rx.test(a?.name || ''))
    if (found?.browser_download_url) return found.browser_download_url
  }
  return ''
}

function parseReleaseTagFromUrl(location, repo = DEFAULT_REPO) {
  if (typeof location !== 'string' || !location) return null
  let parsed
  try {
    parsed = new URL(location, `https://github.com/${repo}/releases/latest`)
  } catch {
    return null
  }
  const prefix = `/${repo}/releases/tag/`
  if (parsed.origin !== 'https://github.com' || !parsed.pathname.startsWith(prefix)) return null
  const raw = parsed.pathname.slice(prefix.length).split('/')[0]
  if (!raw) return null
  const tag = decodeURIComponent(raw)
  const version = tag.replace(/^v/i, '')
  if (!/^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]+)?$/.test(version)) return null
  return {
    tag,
    latest: version,
    releaseUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
  }
}

async function checkFromWebRedirect({ current, repo, fetchImpl, timeoutMs }) {
  const releasesBase = `https://github.com/${repo}/releases`
  const res = await fetchImpl(`${releasesBase}/latest`, {
    method: 'HEAD',
    redirect: 'manual',
    headers: { 'User-Agent': `PC-Use/${current}` },
    signal: AbortSignal.timeout(timeoutMs),
  })
  const loc = res.headers?.get?.('location') || res.url || ''
  if (res.status === 404 || loc === releasesBase || loc === `${releasesBase}/`) {
    return {
      current,
      latest: current,
      available: false,
      releaseUrl: releasesBase,
      downloadUrl: releasesBase,
      checkedAt: Date.now(),
    }
  }
  const parsed = parseReleaseTagFromUrl(loc, repo)
  if (!parsed) {
    throw Error(`Could not determine latest GitHub Release (${res.status}).`)
  }
  return {
    current,
    latest: parsed.latest,
    available: newerVersion(parsed.latest, current),
    releaseUrl: parsed.releaseUrl,
    downloadUrl: parsed.releaseUrl,
    checkedAt: Date.now(),
  }
}

async function checkForUpdate({
  current,
  repo = DEFAULT_REPO,
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  const releasesBase = `https://github.com/${repo}/releases`
  let apiError = null
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'User-Agent': `PC-Use/${current}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 404) {
      return {
        current,
        latest: current,
        available: false,
        releaseUrl: releasesBase,
        downloadUrl: releasesBase,
        checkedAt: Date.now(),
      }
    }
    if (res.ok) {
      const rel = await res.json()
      const latest = String(rel.tag_name || rel.name || current).replace(/^v/i, '')
      const releaseUrl = typeof rel.html_url === 'string' && rel.html_url.startsWith(`https://github.com/${repo}/`)
        ? rel.html_url
        : releasesBase
      const assetUrl = pickAsset(rel.assets, platform)
      const downloadUrl = assetUrl.startsWith(`https://github.com/${repo}/`) ? assetUrl : releaseUrl
      return {
        current,
        latest,
        available: newerVersion(latest, current),
        releaseUrl,
        downloadUrl,
        checkedAt: Date.now(),
      }
    }
    apiError = Error(`Could not reach GitHub Releases (${res.status}).`)
  } catch (err) {
    apiError = err
  }

  // Fallback to GitHub's web redirect (/releases/latest) which has no REST API rate limit.
  try {
    return await checkFromWebRedirect({ current, repo, fetchImpl, timeoutMs })
  } catch (fallbackErr) {
    throw apiError || fallbackErr
  }
}

module.exports = {
  DEFAULT_REPO,
  newerVersion,
  pickAsset,
  parseReleaseTagFromUrl,
  checkForUpdate,
}
