import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ConfigurationValidationError,
  JsonProfileRepository,
  type ConfigurationMigrationNotice
} from '@chromashift/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createSettingsStores } from '@main/app-settings.js'
import { LearnedGammaLimits } from '@main/learned-gamma-limits.js'
import { AppDataProfileConfigurationStorage } from '@main/profile-configuration-storage.js'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

async function createTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'chromashift-preview-migration-'))
  directories.push(directory)
  return directory
}

function readFixture(name: string): Promise<string> {
  return readFile(new URL(`../../../../fixtures/preview-releases/${name}`, import.meta.url), 'utf8')
}

describe('Preview release persistence compatibility (#133)', () => {
  describe('profiles.json', () => {
    it('migrates preview.1–preview.4 schema v2 profiles without losing targets, apps, or disconnected displays', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'profiles.json')
      const original = await readFixture('profiles-preview-1-v2.json')
      await writeFile(filePath, original, 'utf8')

      const notices: ConfigurationMigrationNotice[] = []
      const repository = new JsonProfileRepository(
        new AppDataProfileConfigurationStorage(filePath),
        { onMigrationNotice: (notice) => notices.push(notice) }
      )

      const loaded = await repository.getConfiguration()
      expect(loaded.schemaVersion).toBe(3)
      expect(loaded.settings.defaultProfileId).toBe('default')
      expect(loaded.profiles.map((profile) => profile.id)).toEqual([
        'default',
        'fps-game',
        'photo-edit'
      ])

      const defaultProfile = loaded.profiles[0]!
      expect(defaultProfile.displays).toEqual([
        {
          displayId: 'display:primary-edid',
          color: {
            brightness: 55,
            contrast: 50,
            gamma: 1,
            saturation: 60,
            hue: 0,
            colorTemperature: 50
          }
        }
      ])

      const gameProfile = loaded.profiles[1]!
      expect(gameProfile.applications).toEqual([
        {
          executableName: 'cs2.exe',
          executablePath:
            'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\bin\\win64\\cs2.exe'
        }
      ])
      expect(gameProfile.displays).toEqual([
        {
          displayId: 'display:primary-edid',
          color: {
            brightness: 100,
            contrast: 50,
            gamma: 2.3,
            saturation: 85,
            hue: 0,
            colorTemperature: 50
          }
        },
        {
          displayId: 'display:disconnected-edid',
          color: {
            brightness: 50,
            contrast: 62,
            gamma: 1,
            saturation: 50,
            hue: 12,
            colorTemperature: 50
          }
        }
      ])

      expect(loaded.profiles[2]!.enabled).toBe(false)
      expect(notices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'completedDisplayColorSettings',
            profileId: 'default',
            displayId: 'display:primary-edid',
            discardedRememberedSettings: ['contrast']
          }),
          expect.objectContaining({
            code: 'completedDisplayColorSettings',
            profileId: 'fps-game',
            displayId: 'display:primary-edid',
            gammaAdjustment: { from: 2.7, to: 2.3, brightness: 100 }
          })
        ])
      )

      // Migrating v2 persists schema v3 atomically so subsequent loads do not re-migrate.
      const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as { schemaVersion: number }
      expect(onDisk.schemaVersion).toBe(3)
    })

    it('loads preview.5–preview.18 schema v3 profiles losslessly without rewriting the file', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'profiles.json')
      const original = await readFixture('profiles-preview-5-v3.json')
      await writeFile(filePath, original, 'utf8')

      const notices: ConfigurationMigrationNotice[] = []
      const repository = new JsonProfileRepository(
        new AppDataProfileConfigurationStorage(filePath),
        { onMigrationNotice: (notice) => notices.push(notice) }
      )

      const loaded = await repository.getConfiguration()
      expect(loaded).toEqual(JSON.parse(original))
      expect(notices).toEqual([])
      expect(await readFile(filePath, 'utf8')).toBe(original)
    })
  })

  describe('preferences.json', () => {
    it.each([
      ['preferences-legacy-v1.json', 3],
      ['preferences-preview-1-v2.json', 3],
      ['preferences-pre-preview-16-v3-notifications.json', 4],
      ['preferences-preview-16-v3.json', 5]
    ] as const)(
      'loads %s through SettingsSliceStore, preserves values, and leaves the file intact on read',
      async (fixtureName, expectedShortcuts) => {
        const directory = await createTempDir()
        const filePath = join(directory, 'preferences.json')
        const original = await readFixture(fixtureName)
        await writeFile(filePath, original, 'utf8')

        const stores = createSettingsStores(directory)
        const loaded = await stores.preferences.load()

        expect(loaded.schemaVersion).toBe(3)
        expect(loaded.launchAtStartup).toBe(true)
        expect(loaded.launchBehavior).toBe('app')
        expect(loaded.closeBehavior).toBe('shutdown')
        expect(loaded.theme).toBe('dark')
        expect(loaded.shortcutBindings).toHaveLength(expectedShortcuts)
        expect(loaded.shortcutBindings).toContainEqual({
          action: { kind: 'profile', profileId: 'fps-game' },
          accelerator: 'CommandOrControl+Shift+1'
        })
        expect('profileChangeNotifications' in loaded).toBe(false)
        expect('notificationsEnabled' in loaded).toBe(false)

        // Read must not rewrite the file on disk.
        expect(await readFile(filePath, 'utf8')).toBe(original)

        // Next explicit save writes schema v3 without retired notification fields.
        const saved = await stores.preferences.update((current) => ({ ...current, theme: 'light' }))
        expect(saved.schemaVersion).toBe(3)
        expect(saved.theme).toBe('light')
        const onDisk = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
        expect(onDisk['schemaVersion']).toBe(3)
        expect(onDisk['profileChangeNotifications']).toBeUndefined()
        expect(onDisk['notificationsEnabled']).toBeUndefined()
      }
    )
  })

  describe('window-state.json', () => {
    it('loads preview.1–preview.18 schema v1 window state without rewriting the file', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'window-state.json')
      const original = await readFixture('window-state-preview-1-v1.json')
      await writeFile(filePath, original, 'utf8')

      const stores = createSettingsStores(directory)
      const loaded = await stores.windowState.load()

      expect(loaded).toEqual({
        schemaVersion: 1,
        miniPanelPosition: { x: 1480, y: 620 },
        windowBounds: { x: 240, y: 140, width: 1080, height: 740 },
        windowMaximized: false
      })
      expect(await readFile(filePath, 'utf8')).toBe(original)
    })
  })

  describe('chroma-shift.json', () => {
    it('loads preview.1–preview.18 schema v1 intent including a pending resume record without rewriting', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'chroma-shift.json')
      const original = await readFixture('chroma-shift-preview-1-v1.json')
      await writeFile(filePath, original, 'utf8')

      const stores = createSettingsStores(directory)
      const loaded = await stores.chromaShiftIntent.load()

      expect(loaded).toEqual({
        schemaVersion: 1,
        chromaShiftStatus: 'safetyBlocked',
        pendingControlOperation: 'resume',
        intendedActivationMode: { kind: 'manual', profileId: 'fps-game' },
        intendedTarget: { kind: 'profile', profileId: 'fps-game' }
      })
      expect(await readFile(filePath, 'utf8')).toBe(original)
    })
  })

  describe('display-limits.json', () => {
    it('loads preview.16–preview.18 schema v1 learned gamma limits without rewriting the file', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'display-limits.json')
      const original = await readFixture('display-limits-preview-16-v1.json')
      await writeFile(filePath, original, 'utf8')

      const limits = new LearnedGammaLimits(filePath, { write: () => undefined })
      const loaded = await limits.load()

      expect(loaded).toEqual(JSON.parse(original))
      expect(await readFile(filePath, 'utf8')).toBe(original)
    })

    it('starts empty when upgrading from preview.1–preview.15 without display-limits.json', async () => {
      const directory = await createTempDir()
      const filePath = join(directory, 'display-limits.json')
      const limits = new LearnedGammaLimits(filePath, { write: () => undefined })

      expect(await limits.load()).toEqual({ schemaVersion: 1, displays: {} })
      await expect(readFile(filePath, 'utf8')).rejects.toThrow()
    })
  })

  describe('unreadable and invalid persisted slices fail visibly without silent replacement', () => {
    const invalidPayloads = [
      ['corrupt JSON', '{ not valid json'],
      ['unsupported schema version', '{"schemaVersion": 999}']
    ] as const

    it.each(invalidPayloads)(
      'rejects %s in profiles.json and leaves the file untouched',
      async (_label, contents) => {
        const directory = await createTempDir()
        const filePath = join(directory, 'profiles.json')
        await writeFile(filePath, contents, 'utf8')

        const repository = new JsonProfileRepository(
          new AppDataProfileConfigurationStorage(filePath)
        )
        await expect(repository.getConfiguration()).rejects.toBeInstanceOf(
          ConfigurationValidationError
        )
        expect(await readFile(filePath, 'utf8')).toBe(contents)
      }
    )

    it.each(invalidPayloads)(
      'rejects %s in preferences.json, window-state.json, chroma-shift.json, and display-limits.json without rewriting',
      async (_label, contents) => {
        const directory = await createTempDir()
        const files = [
          'preferences.json',
          'window-state.json',
          'chroma-shift.json',
          'display-limits.json'
        ] as const
        for (const name of files) {
          await writeFile(join(directory, name), contents, 'utf8')
        }

        const stores = createSettingsStores(directory)
        const limits = new LearnedGammaLimits(join(directory, 'display-limits.json'), {
          write: () => undefined
        })

        await expect(stores.preferences.load()).rejects.toThrow()
        await expect(stores.windowState.load()).rejects.toThrow()
        await expect(stores.chromaShiftIntent.load()).rejects.toThrow()
        await expect(limits.load()).rejects.toThrow()

        for (const name of files) {
          expect(await readFile(join(directory, name), 'utf8')).toBe(contents)
        }
      }
    )
  })
})
