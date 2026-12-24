/** Modal dialog for editing Plane project to local Git repository mappings. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProjectMapping } from '../types.ts'
import type {
  AutopilotApiResult, PlaneCatalogResponse, PlaneCatalogWorkspaceOption, PlaneProjectMetaResponse,
  PlaneProjectStateOption, ProjectMappingDraft, ProjectWriteBackDraft,
} from './api.ts'
import css from './PlaneAutopilotPage.module.css'

type Translate = PropsLocale<'plane.autopilot'>['t']

interface DraftRow extends ProjectMappingDraft {
  readonly rowKey: string
  readonly loadedStates: readonly PlaneProjectStateOption[]
  readonly loadingStates: boolean
  readonly statesError: string | null
  readonly pickingDir: boolean
}

/** Props of {@link ProjectSettingsModal}. */
export interface ProjectSettingsModalProps {
  /** Current saved project mappings. */
  readonly projects: readonly ProjectMapping[]
  /** Load available Plane workspaces and projects. */
  readonly loadCatalog: () => Promise<PlaneCatalogResponse>
  /** Load Plane project workflow states. */
  readonly loadProjectMeta: (workspaceSlug: string, projectId: string) => Promise<PlaneProjectMetaResponse>
  /** Persist the complete mapping list. */
  readonly saveProjects: (projects: readonly ProjectMappingDraft[]) => Promise<AutopilotApiResult>
  /** Open the Host/Desktop folder picker to choose a local repository path. */
  readonly pickDirectory: () => Promise<string | null>
  /** Called with the updated state response after a successful save. */
  readonly onSaved: (result: Extract<AutopilotApiResult, { readonly ok: true }>) => void
  /** Close the modal without saving. */
  readonly onClose: () => void
  /** Localized translator. */
  readonly t: Translate
}

function toDraftRow(mapping: ProjectMapping, index: number): DraftRow {
  return {
    rowKey: `saved-${mapping.projectId}-${index}`,
    workspaceSlug: mapping.workspaceSlug,
    projectId: mapping.projectId,
    enabled: mapping.enabled,
    repositoryPath: mapping.repositoryPath,
    triggerStateIds: [...mapping.triggerStateIds],
    writeBack: {
      analyzing: mapping.writeBack.analyzing,
      blocked: mapping.writeBack.blocked,
      developing: mapping.writeBack.developing,
      done: mapping.writeBack.done,
    },
    baseBranch: mapping.baseBranch,
    remote: mapping.remote,
    branchTemplate: mapping.branchTemplate,
    serialDevelopment: mapping.serialDevelopment,
    setupCommand: mapping.setupCommand,
    loadedStates: [],
    loadingStates: false,
    statesError: null,
    pickingDir: false,
  }
}

function emptyDraftRow(index: number): DraftRow {
  return {
    rowKey: `new-${Date.now()}-${index}`,
    workspaceSlug: '',
    projectId: '',
    enabled: true,
    repositoryPath: '',
    triggerStateIds: [],
    writeBack: { analyzing: null, blocked: null, developing: null, done: null },
    baseBranch: 'main',
    remote: 'origin',
    branchTemplate: 'plane/{key}',
    serialDevelopment: false,
    setupCommand: null,
    loadedStates: [],
    loadingStates: false,
    statesError: null,
    pickingDir: false,
  }
}

/**
 * Render the project mappings settings modal.
 * @param props - current mappings, API actions, directory picker, close handler, and translator.
 * @returns modal overlay element.
 */
export function ProjectSettingsModal({
  projects, loadCatalog, loadProjectMeta, saveProjects, pickDirectory, onSaved, onClose, t,
}: ProjectSettingsModalProps): ReactNode {
  const [rows, setRows] = useState<readonly DraftRow[]>(() => projects.map(toDraftRow))
  const [catalog, setCatalog] = useState<readonly PlaneCatalogWorkspaceOption[]>([])
  const [loadingCatalog, setLoadingCatalog] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const patchRow = useCallback((rowKey: string, patch: Partial<DraftRow>): void => {
    setRows(current => current.map(row => (row.rowKey === rowKey ? { ...row, ...patch } : row)))
  }, [])

  const fetchStatesFor = useCallback(async (rowKey: string, workspaceSlug: string, projectId: string): Promise<void> => {
    const slug = workspaceSlug.trim()
    const id = projectId.trim()
    if (slug.length === 0 || id.length === 0) return
    patchRow(rowKey, { loadingStates: true, statesError: null })
    const result = await loadProjectMeta(slug, id)
    if (!result.ok) {
      patchRow(rowKey, { loadingStates: false, statesError: result.message })
      return
    }
    patchRow(rowKey, { loadingStates: false, loadedStates: result.states, statesError: null })
  }, [loadProjectMeta, patchRow])

  useEffect(() => {
    let alive = true
    void loadCatalog().then((result) => {
      if (!alive) return
      setLoadingCatalog(false)
      if (result.ok) setCatalog(result.workspaces)
    })
    return () => { alive = false }
  }, [loadCatalog])

  const initialRowsRef = useRef(rows)
  useEffect(() => {
    for (const row of initialRowsRef.current) {
      if (row.workspaceSlug.length > 0 && row.projectId.length > 0 && row.loadedStates.length === 0 && !row.loadingStates) {
        void fetchStatesFor(row.rowKey, row.workspaceSlug, row.projectId)
      }
    }
  }, [fetchStatesFor])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [onClose, saving])

  const catalogOptions = useMemo(() => {
    const list: { readonly value: string; readonly slug: string; readonly projectId: string; readonly label: string }[] = []
    for (const ws of catalog) {
      for (const project of ws.projects) {
        const prefix = project.identifier.length > 0 ? `${project.identifier} — ` : ''
        list.push({
          value: `${ws.slug}::${project.id}`,
          slug: ws.slug,
          projectId: project.id,
          label: `${prefix}${project.name} (${ws.name || ws.slug})`,
        })
      }
    }
    return list
  }, [catalog])

  const handleSelectProject = (row: DraftRow, encoded: string): void => {
    const match = catalogOptions.find(option => option.value === encoded)
    if (match === undefined) {
      patchRow(row.rowKey, {
        workspaceSlug: '',
        projectId: '',
        loadedStates: [],
        triggerStateIds: [],
        writeBack: { analyzing: null, blocked: null, developing: null, done: null },
        statesError: null,
      })
      return
    }
    patchRow(row.rowKey, {
      workspaceSlug: match.slug,
      projectId: match.projectId,
      loadedStates: [],
      triggerStateIds: [],
      writeBack: { analyzing: null, blocked: null, developing: null, done: null },
      statesError: null,
    })
    void fetchStatesFor(row.rowKey, match.slug, match.projectId)
  }

  const handlePickDirectory = async (row: DraftRow): Promise<void> => {
    patchRow(row.rowKey, { pickingDir: true })
    try {
      const picked = await pickDirectory()
      if (picked !== null && picked.trim().length > 0) {
        patchRow(row.rowKey, { repositoryPath: picked.trim(), pickingDir: false })
        return
      }
    } catch {
      // Picker cancelled or unavailable; keep the existing path unchanged.
    }
    patchRow(row.rowKey, { pickingDir: false })
  }

  const toggleState = (row: DraftRow, stateId: string): void => {
    const exists = row.triggerStateIds.includes(stateId)
    const next = exists
      ? row.triggerStateIds.filter(id => id !== stateId)
      : [...row.triggerStateIds, stateId]
    patchRow(row.rowKey, { triggerStateIds: next })
  }

  const patchWriteBack = (row: DraftRow, phase: keyof ProjectWriteBackDraft, value: string): void => {
    patchRow(row.rowKey, {
      writeBack: {
        ...row.writeBack,
        [phase]: value.length > 0 ? value : null,
      },
    })
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    const payload: ProjectMappingDraft[] = rows.map(row => ({
      workspaceSlug: row.workspaceSlug.trim(),
      projectId: row.projectId.trim(),
      enabled: row.enabled,
      repositoryPath: row.repositoryPath.trim(),
      triggerStateIds: row.triggerStateIds,
      writeBack: row.writeBack,
      baseBranch: row.baseBranch.trim() || 'main',
      remote: row.remote.trim() || 'origin',
      branchTemplate: row.branchTemplate.trim() || 'plane/{key}',
      serialDevelopment: row.serialDevelopment,
      setupCommand: row.setupCommand !== null && row.setupCommand.trim().length > 0 ? row.setupCommand.trim() : null,
    }))
    const result = await saveProjects(payload)
    setSaving(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    onSaved(result)
    onClose()
  }

  return (
    <div
      className={css.modalBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label={t('settingsTitle')}
      onClick={(event) => { if (event.target === event.currentTarget && !saving) onClose() }}
    >
      <div className={css.modalCard}>
        <header className={css.modalHeader}>
          <h2 className={css.modalTitle}>{t('settingsTitle')}</h2>
          <div className={css.modalHeaderActions}>
            <button
              type="button"
              className={css.secondaryButton}
              disabled={saving}
              onClick={() => { setRows(current => [...current, emptyDraftRow(current.length)]) }}
            >
              {t('settingsAddProject')}
            </button>
            <button type="button" className={css.ghostButton} disabled={saving} onClick={onClose}>
              {t('settingsClose')}
            </button>
          </div>
        </header>

        <div className={css.modalBody}>
          {error !== null && (
            <div className={css.errorNotice} role="alert">{error}</div>
          )}

          {rows.length === 0 ? (
            <p className={css.emptyBody}>{t('settingsEmpty')}</p>
          ) : (
            <div className={css.mappingList}>
              {rows.map((row) => {
                const selectedCatalogValue = row.workspaceSlug.length > 0 && row.projectId.length > 0
                  ? `${row.workspaceSlug}::${row.projectId}`
                  : ''
                return (
                  <section key={row.rowKey} className={css.mappingCard}>
                    <div className={css.mappingRowTop}>
                      <label className={css.checkboxLabel}>
                        <input
                          type="checkbox"
                          checked={row.enabled}
                          onChange={(event) => { patchRow(row.rowKey, { enabled: event.target.checked }) }}
                        />
                        <span>{t('settingsEnabled')}</span>
                      </label>
                      <button
                        type="button"
                        className={css.dangerGhostButton}
                        disabled={saving}
                        onClick={() => { setRows(current => current.filter(item => item.rowKey !== row.rowKey)) }}
                      >
                        {t('settingsRemove')}
                      </button>
                    </div>

                    <div className={css.fieldGrid}>
                      {catalogOptions.length > 0 ? (
                        <label className={`${css.field} ${css.fieldFull}`}>
                          <span className={css.fieldLabel}>{t('settingsProject')}</span>
                          <select
                            className={css.select}
                            value={selectedCatalogValue}
                            onChange={(event) => { handleSelectProject(row, event.target.value) }}
                          >
                            <option value="">{t('settingsSelectProject')}</option>
                            {catalogOptions.map(option => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <>
                          <label className={css.field}>
                            <span className={css.fieldLabel}>{t('settingsWorkspaceSlug')}</span>
                            <input
                              type="text"
                              className={css.input}
                              value={row.workspaceSlug}
                              disabled={loadingCatalog}
                              onChange={(event) => { patchRow(row.rowKey, { workspaceSlug: event.target.value }) }}
                            />
                          </label>

                          <label className={css.field}>
                            <span className={css.fieldLabel}>{t('settingsProjectId')}</span>
                            <div className={css.inlineInputRow}>
                              <input
                                type="text"
                                className={css.input}
                                value={row.projectId}
                                disabled={loadingCatalog}
                                onChange={(event) => { patchRow(row.rowKey, { projectId: event.target.value }) }}
                              />
                              <button
                                type="button"
                                className={css.secondaryButton}
                                disabled={row.loadingStates || row.workspaceSlug.trim().length === 0 || row.projectId.trim().length === 0}
                                onClick={() => { void fetchStatesFor(row.rowKey, row.workspaceSlug, row.projectId) }}
                              >
                                {row.loadingStates ? t('settingsLoadingStates') : t('settingsLoadStates')}
                              </button>
                            </div>
                          </label>
                        </>
                      )}

                      <label className={`${css.field} ${css.fieldFull}`}>
                        <span className={css.fieldLabel}>{t('settingsRepoPath')}</span>
                        <div className={css.inlineInputRow}>
                          <input
                            type="text"
                            className={css.input}
                            value={row.repositoryPath}
                            onChange={(event) => { patchRow(row.rowKey, { repositoryPath: event.target.value }) }}
                          />
                          <button
                            type="button"
                            className={css.secondaryButton}
                            disabled={row.pickingDir || saving}
                            onClick={() => { void handlePickDirectory(row) }}
                          >
                            {row.pickingDir ? t('settingsChoosingDir') : t('settingsChooseDir')}
                          </button>
                        </div>
                      </label>

                      <div className={`${css.field} ${css.fieldFull}`}>
                        <span className={css.fieldLabel}>{t('settingsTriggerStates')}</span>
                        {row.statesError !== null && (
                          <div className={css.inlineError}>{row.statesError}</div>
                        )}
                        {row.loadingStates ? (
                          <span className={css.fieldHint}>{t('settingsLoadingStates')}</span>
                        ) : row.loadedStates.length > 0 ? (
                          <div className={css.stateChipGroup}>
                            {row.loadedStates.map((state) => {
                              const selected = row.triggerStateIds.includes(state.id)
                              return (
                                <button
                                  key={state.id}
                                  type="button"
                                  className={selected ? css.stateChipSelected : css.stateChip}
                                  onClick={() => { toggleState(row, state.id) }}
                                >
                                  {state.name}
                                </button>
                              )
                            })}
                          </div>
                        ) : (
                          <span className={css.fieldHint}>
                            {loadingCatalog ? t('settingsLoadingProjects') : t('settingsStatesHint')}
                          </span>
                        )}
                      </div>

                      {row.loadedStates.length > 0 && (
                        <div className={`${css.field} ${css.fieldFull}`}>
                          <span className={css.fieldLabel}>{t('settingsWriteBack')}</span>
                          <div className={css.fieldGrid}>
                            {([
                              ['analyzing', 'settingsWriteBackAnalyzing'],
                              ['blocked', 'settingsWriteBackBlocked'],
                              ['developing', 'settingsWriteBackDeveloping'],
                              ['done', 'settingsWriteBackDone'],
                            ] as const).map(([phase, labelKey]) => (
                              <label key={phase} className={css.field}>
                                <span className={css.fieldLabel}>{t(labelKey)}</span>
                                <select
                                  className={css.select}
                                  value={row.writeBack[phase] ?? ''}
                                  onChange={(event) => { patchWriteBack(row, phase, event.target.value) }}
                                >
                                  <option value="">{t('settingsWriteBackNone')}</option>
                                  {row.loadedStates.map(state => (
                                    <option key={state.id} value={state.id}>{state.name}</option>
                                  ))}
                                </select>
                              </label>
                            ))}
                          </div>
                        </div>
                      )}

                      <label className={css.field}>
                        <span className={css.fieldLabel}>{t('settingsBaseBranch')}</span>
                        <input
                          type="text"
                          className={css.input}
                          value={row.baseBranch}
                          onChange={(event) => { patchRow(row.rowKey, { baseBranch: event.target.value }) }}
                        />
                      </label>

                      <label className={css.field}>
                        <span className={css.fieldLabel}>{t('settingsRemote')}</span>
                        <input
                          type="text"
                          className={css.input}
                          value={row.remote}
                          onChange={(event) => { patchRow(row.rowKey, { remote: event.target.value }) }}
                        />
                      </label>

                      <label className={css.field}>
                        <span className={css.fieldLabel}>{t('settingsBranchTemplate')}</span>
                        <input
                          type="text"
                          className={css.input}
                          value={row.branchTemplate}
                          onChange={(event) => { patchRow(row.rowKey, { branchTemplate: event.target.value }) }}
                        />
                      </label>

                      <label className={css.field}>
                        <span className={css.fieldLabel}>{t('settingsSetupCommand')}</span>
                        <input
                          type="text"
                          className={css.input}
                          value={row.setupCommand ?? ''}
                          onChange={(event) => {
                            patchRow(row.rowKey, { setupCommand: event.target.value.length > 0 ? event.target.value : null })
                          }}
                        />
                      </label>

                      <label className={`${css.checkboxLabel} ${css.fieldFull}`}>
                        <input
                          type="checkbox"
                          checked={row.serialDevelopment}
                          onChange={(event) => { patchRow(row.rowKey, { serialDevelopment: event.target.checked }) }}
                        />
                        <span>{t('settingsSerialDev')}</span>
                      </label>
                    </div>
                  </section>
                )
              })}
            </div>
          )}
        </div>

        <footer className={css.modalFooter}>
          <button type="button" className={css.secondaryButton} disabled={saving} onClick={onClose}>
            {t('settingsClose')}
          </button>
          <button type="button" className={css.primaryButton} disabled={saving} onClick={() => { void handleSave() }}>
            {saving ? t('settingsSaving') : t('settingsSave')}
          </button>
        </footer>
      </div>
    </div>
  )
}
