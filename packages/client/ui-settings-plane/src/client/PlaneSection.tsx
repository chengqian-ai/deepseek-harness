/** Settings section for viewing, testing, configuring, and removing the Host Plane PAT binding. */
import { useCallback, useEffect, useState, type ChangeEvent, type SubmitEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PlaneAuthStatus, PlaneSettingsResponse } from '@deepseek-ai/dsh-host-authentication-plane/types'
import css from './PlaneSection.module.css'

/** Host operations injected into the Cordis-free Plane settings component. */
export interface PlaneSectionInjected {
  /** Fetch the current safe Plane binding status from the Host. */
  loadStatus: () => Promise<PlaneSettingsResponse>
  /** Verify and save a Plane origin and Personal Access Token on the Host. */
  configure: (input: { readonly origin?: string | undefined; readonly pat: string }) => Promise<PlaneSettingsResponse>
  /** Re-verify the stored Plane Personal Access Token against Plane. */
  testConnection: () => Promise<PlaneSettingsResponse>
  /** Remove the stored Plane Personal Access Token from the Host. */
  disconnect: () => Promise<PlaneSettingsResponse>
  /** Sign out of the current Plane browser session and return to the Plane login page. */
  signOut: () => Promise<void>
}

/** Composed props for {@link PlaneSection}. */
export type PlaneSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.plane'> & InjectFace<PlaneSectionInjected>

type Feedback = { readonly kind: 'success' | 'error'; readonly text: string } | null

/** Settings section for managing the Host's Plane Personal Access Token connection. */
export function PlaneSection({ t, loadStatus, configure, testConnection, disconnect, signOut }: PlaneSectionProps) {
  const [status, setStatus] = useState<PlaneAuthStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [origin, setOrigin] = useState('')
  const [pat, setPat] = useState('')
  const [busyAction, setBusyAction] = useState<'save' | 'test' | 'disconnect' | 'signout' | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    const result = await loadStatus()
    if (result.ok) {
      setStatus(result.status)
      setOrigin(result.status.origin ?? '')
    } else {
      setFeedback({ kind: 'error', text: result.message || t('loadFailed') })
    }
    setLoading(false)
  }, [loadStatus, t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleSave = useCallback(async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    setFeedback(null)
    const trimmedOrigin = origin.trim()
    const trimmedPat = pat.trim()
    if (!status?.originLocked && trimmedOrigin.length === 0) {
      setFeedback({ kind: 'error', text: t('originRequired') })
      return
    }
    if (trimmedPat.length === 0) {
      setFeedback({ kind: 'error', text: t('tokenRequired') })
      return
    }
    setBusyAction('save')
    const result = await configure({
      origin: status?.originLocked ? undefined : trimmedOrigin,
      pat: trimmedPat,
    })
    setBusyAction(null)
    if (result.ok) {
      setStatus(result.status)
      setOrigin(result.status.origin ?? trimmedOrigin)
      setPat('')
      setFeedback({ kind: 'success', text: t('savedSuccess') })
    } else {
      if (result.status !== undefined) setStatus(result.status)
      setFeedback({ kind: 'error', text: result.message || t('requestFailed') })
    }
  }, [configure, origin, pat, status?.originLocked, t])

  const handleTest = useCallback(async () => {
    setFeedback(null)
    setBusyAction('test')
    const result = await testConnection()
    setBusyAction(null)
    if (result.ok) {
      setStatus(result.status)
      setFeedback({ kind: 'success', text: t('testSuccess') })
    } else {
      if (result.status !== undefined) setStatus(result.status)
      setFeedback({ kind: 'error', text: result.message || t('requestFailed') })
    }
  }, [t, testConnection])

  const handleDisconnect = useCallback(async () => {
    setFeedback(null)
    setBusyAction('disconnect')
    const result = await disconnect()
    setBusyAction(null)
    if (result.ok) {
      setStatus(result.status)
      setPat('')
      setFeedback({ kind: 'success', text: t('disconnectedSuccess') })
    } else {
      setFeedback({ kind: 'error', text: result.message || t('requestFailed') })
    }
  }, [disconnect, t])

  const handleSignOut = useCallback(async () => {
    setFeedback(null)
    setBusyAction('signout')
    try {
      await signOut()
    } catch {
      setBusyAction(null)
      setFeedback({ kind: 'error', text: t('requestFailed') })
    }
  }, [signOut, t])

  const onTestClick = useCallback(() => { void handleTest() }, [handleTest])
  const onDisconnectClick = useCallback(() => { void handleDisconnect() }, [handleDisconnect])
  const onSignOutClick = useCallback(() => { void handleSignOut() }, [handleSignOut])
  const onFormSubmit = useCallback((event: SubmitEvent<HTMLFormElement>) => { void handleSave(event) }, [handleSave])
  const onOriginChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setOrigin(event.target.value) }, [])
  const onPatChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setPat(event.target.value) }, [])

  const connected = status?.connected === true
  const badgeText = loading
    ? t('statusLoading')
    : connected
      ? t('statusConnected')
      : t('statusDisconnected')

  return (
    <div className={css.section}>
      <div className={css.card}>
        <div className={css.header}>
          <div className={css.titleGroup}>
            <h3 className={css.title}>{t('title')}</h3>
            <p className={css.description}>{t('description')}</p>
          </div>
          <span className={`${css.badge} ${connected ? css.badgeConnected : ''}`}>{badgeText}</span>
        </div>

        {connected && status.profile !== null && (
          <div className={css.profileBox}>
            <div className={css.profileInfo}>
              <span className={css.profileName}>{status.profile.displayName}</span>
              <span className={css.profileMeta}>
                {status.profile.email}
                {status.tokenHint ? ` · ${t('tokenStoredLabel')}: ${status.tokenHint}` : ''}
                {status.workspaceSlug ? ` · ${t('workspaceLabel')}: ${status.workspaceSlug}` : ''}
              </span>
            </div>
            <div className={css.actions}>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={onTestClick}
              >
                {busyAction === 'test' ? t('testingButton') : t('testButton')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={onDisconnectClick}
              >
                {busyAction === 'disconnect' ? t('disconnectingButton') : t('disconnectButton')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={onSignOutClick}
              >
                {busyAction === 'signout' ? t('signingOutButton') : t('signOutButton')}
              </Button>
            </div>
          </div>
        )}

        {feedback !== null && (
          <div
            role="status"
            className={`${css.feedback} ${feedback.kind === 'error' ? css.feedbackError : css.feedbackSuccess}`}
          >
            {feedback.text}
          </div>
        )}

        <form className={css.form} onSubmit={onFormSubmit}>
          <div className={css.field}>
            <label className={css.label} htmlFor="dsh-plane-origin">{t('originLabel')}</label>
            <input
              id="dsh-plane-origin"
              className={css.input}
              type="url"
              value={origin}
              disabled={loading || busyAction !== null || status?.originLocked === true}
              placeholder={t('originPlaceholder')}
              onChange={onOriginChange}
            />
            {status?.originLocked === true && (
              <span className={css.hint}>{t('originLockedHint')}</span>
            )}
          </div>

          <div className={css.field}>
            <label className={css.label} htmlFor="dsh-plane-pat">{t('tokenLabel')}</label>
            <input
              id="dsh-plane-pat"
              className={css.input}
              type="password"
              value={pat}
              disabled={loading || busyAction !== null}
              placeholder={t('tokenPlaceholder')}
              autoComplete="off"
              onChange={onPatChange}
            />
          </div>

          <div className={css.actions}>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={loading || busyAction !== null}
            >
              {busyAction === 'save' ? t('savingButton') : t('saveButton')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
