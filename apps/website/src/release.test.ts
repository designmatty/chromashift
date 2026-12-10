import { describe, expect, it, vi } from 'vitest'
import {
  fetchLatestInstaller,
  installerLine,
  releasesApiUrl,
  selectLatestInstaller
} from '@/release'

const download = 'https://github.com/designmatty/chromashift/releases/download'

function release(
  tag: string,
  publishedAt: string,
  assetNames: string[],
  draft = false,
  prerelease = tag.includes('-')
) {
  return {
    draft,
    prerelease,
    tag_name: tag,
    published_at: publishedAt,
    assets: assetNames.map((name) => ({
      name,
      browser_download_url: `${download}/${tag}/${name}`
    }))
  }
}

describe('selectLatestInstaller', () => {
  it('chooses the newest preview while no stable release exists', () => {
    const releases = [
      release('v0.1.0-preview.3', '2026-09-01T00:00:00Z', [
        'ChromaShift-0.1.0-preview.3-x64-setup.exe'
      ]),
      release('v0.1.0-preview.4', '2026-09-20T00:00:00Z', [
        'latest.yml',
        'ChromaShift-0.1.0-preview.4-x64-setup.exe.blockmap',
        'ChromaShift-0.1.0-preview.4-x64-setup.exe'
      ])
    ]

    expect(selectLatestInstaller(releases)).toEqual({
      filename: 'ChromaShift-0.1.0-preview.4-x64-setup.exe',
      url: `${download}/v0.1.0-preview.4/ChromaShift-0.1.0-preview.4-x64-setup.exe`,
      version: '0.1.0-preview.4'
    })
  })

  it('prefers the newest stable release over a newer preview', () => {
    const releases = [
      release('v1.1.0-preview.1', '2027-02-01T00:00:00Z', [
        'ChromaShift-1.1.0-preview.1-x64-setup.exe'
      ]),
      release('v1.0.0', '2027-01-01T00:00:00Z', [
        'latest.yml',
        'ChromaShift-1.0.0-x64-setup.exe.blockmap',
        'ChromaShift-1.0.0-x64-setup.exe'
      ]),
      release('v0.1.0-preview.18', '2026-12-01T00:00:00Z', [
        'ChromaShift-0.1.0-preview.18-x64-setup.exe'
      ])
    ]

    expect(selectLatestInstaller(releases)).toEqual({
      filename: 'ChromaShift-1.0.0-x64-setup.exe',
      url: `${download}/v1.0.0/ChromaShift-1.0.0-x64-setup.exe`,
      version: '1.0.0'
    })
  })

  it('skips a stable release without an installer for an older stable release', () => {
    const releases = [
      release('v1.1.0', '2027-03-01T00:00:00Z', ['notes.txt']),
      release('v1.1.0-preview.1', '2027-02-01T00:00:00Z', [
        'ChromaShift-1.1.0-preview.1-x64-setup.exe'
      ]),
      release('v1.0.0', '2027-01-01T00:00:00Z', ['ChromaShift-1.0.0-x64-setup.exe'])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('1.0.0')
  })

  it('falls back to the newest preview when no stable release ships an installer', () => {
    const releases = [
      release('v1.0.0', '2027-01-01T00:00:00Z', ['latest.yml']),
      release('v0.1.0-preview.18', '2026-12-01T00:00:00Z', [
        'ChromaShift-0.1.0-preview.18-x64-setup.exe'
      ]),
      release('v0.1.0-preview.17', '2026-11-01T00:00:00Z', [
        'ChromaShift-0.1.0-preview.17-x64-setup.exe'
      ])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('0.1.0-preview.18')
  })

  it('treats a pre-release version as a preview even when GitHub does not mark it', () => {
    const releases = [
      release(
        'v1.1.0-preview.1',
        '2027-02-01T00:00:00Z',
        ['ChromaShift-1.1.0-preview.1-x64-setup.exe'],
        false,
        false
      ),
      release('v1.0.0', '2027-01-01T00:00:00Z', ['ChromaShift-1.0.0-x64-setup.exe'])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('1.0.0')
  })

  it('treats a release GitHub marks as prerelease as a preview', () => {
    const releases = [
      release('v1.1.0', '2027-02-01T00:00:00Z', ['ChromaShift-1.1.0-x64-setup.exe'], false, true),
      release('v1.0.0', '2027-01-01T00:00:00Z', ['ChromaShift-1.0.0-x64-setup.exe'])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('1.0.0')
  })

  it('does not treat an installer with an unknown version as stable', () => {
    const releases = [
      release('nightly', '2027-02-01T00:00:00Z', ['Setup-x64-setup.exe']),
      release('v1.0.0', '2027-01-01T00:00:00Z', ['ChromaShift-1.0.0-x64-setup.exe'])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('1.0.0')
  })

  it('ignores a newer stable draft', () => {
    const releases = [
      release('v1.0.0', '2027-01-01T00:00:00Z', ['ChromaShift-1.0.0-x64-setup.exe'], true),
      release('v0.1.0-preview.18', '2026-12-01T00:00:00Z', [
        'ChromaShift-0.1.0-preview.18-x64-setup.exe'
      ])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('0.1.0-preview.18')
  })

  it('reads the version from the installer name when the tag is not a version', () => {
    const releases = [
      release('latest-preview', '2026-09-20T00:00:00Z', [
        'ChromaShift-0.1.0-preview.4-x64-setup.exe'
      ])
    ]

    expect(selectLatestInstaller(releases)?.version).toBe('0.1.0-preview.4')
  })

  it('leaves the version unknown when neither the tag nor the name carries one', () => {
    const releases = [release('nightly', '2026-09-20T00:00:00Z', ['Setup-x64-setup.exe'])]

    expect(selectLatestInstaller(releases)?.version).toBeUndefined()
  })

  it('skips drafts and releases without an x64 installer', () => {
    const releases = [
      release('v0.2.0', '2026-10-01T00:00:00Z', ['ChromaShift-0.2.0-x64-setup.exe'], true),
      release('v0.1.1', '2026-09-25T00:00:00Z', ['notes.txt', 'ChromaShift-0.1.1-arm64-setup.exe']),
      release('v0.1.0', '2026-09-20T00:00:00Z', ['ChromaShift-0.1.0-x64-setup.exe'])
    ]

    expect(selectLatestInstaller(releases)?.filename).toBe('ChromaShift-0.1.0-x64-setup.exe')
  })

  it('ignores download URLs outside the ChromaShift repository', () => {
    const releases = [
      {
        published_at: '2026-09-20T00:00:00Z',
        assets: [
          {
            name: 'ChromaShift-0.1.0-x64-setup.exe',
            browser_download_url: 'https://example.com/ChromaShift-0.1.0-x64-setup.exe'
          }
        ]
      }
    ]

    expect(selectLatestInstaller(releases)).toBeUndefined()
  })

  it('tolerates malformed API payloads', () => {
    expect(selectLatestInstaller({ message: 'Not Found' })).toBeUndefined()
    expect(selectLatestInstaller([null, 'release', { assets: 'none' }])).toBeUndefined()
  })
})

describe('installerLine', () => {
  const installer = {
    filename: 'ChromaShift-0.1.0-preview.4-x64-setup.exe',
    url: `${download}/v0.1.0-preview.4/ChromaShift-0.1.0-preview.4-x64-setup.exe`
  }

  it('names the current version', () => {
    expect(installerLine({ ...installer, version: '0.1.0-preview.4' })).toBe(
      'Current version: ChromaShift 0.1.0-preview.4'
    )
  })

  it('keeps the static fallback text when the version is unknown', () => {
    expect(installerLine({ ...installer, version: undefined })).toBeUndefined()
  })
})

describe('fetchLatestInstaller', () => {
  it('requests the releases API without credentials or a referrer', async () => {
    expect(new URL(releasesApiUrl).searchParams.get('per_page')).toBe('100')
    const fetchImplementation = vi.fn(async () => Response.json([]))

    await fetchLatestInstaller(fetchImplementation)

    expect(fetchImplementation).toHaveBeenCalledWith(releasesApiUrl, {
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    })
  })

  it('returns nothing when GitHub rejects the request', async () => {
    const fetchImplementation = vi.fn(async () => new Response('', { status: 404 }))

    await expect(fetchLatestInstaller(fetchImplementation)).resolves.toBeUndefined()
  })
})
