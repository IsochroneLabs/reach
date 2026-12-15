import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import { useI18n } from '../i18n/i18n'
import { tokenMs } from '../ui/motion'

interface ToastMsg {
  id: number
  text: string
  action?: { label: string; run: () => void }
  /** how long it stays, ms */
  ms: number
}

const Ctx = createContext<(text: string, action?: ToastMsg['action'], opts?: { ms?: number }) => void>(() => {})

/** Default time a message stays. */
const TOAST_MS = 8000

/**
 * One message at a time, announced politely; slides in, and slides out when it expires or is
 * dismissed (`opts.ms` changes how long it stays).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const [msg, setMsg] = useState<ToastMsg | null>(null)
  const [leaving, setLeaving] = useState(false)
  const show = useCallback((text: string, action?: ToastMsg['action'], opts?: { ms?: number }) => {
    setLeaving(false)
    setMsg({ id: Date.now(), text, action, ms: opts?.ms ?? TOAST_MS })
  }, [])
  const hide = useCallback(() => setLeaving(true), [])

  useEffect(() => {
    if (!msg) return
    const h = setTimeout(hide, msg.ms)
    return () => clearTimeout(h)
  }, [msg, hide])

  // after the slide-out the message is removed; a new message in between replaces it at once
  useEffect(() => {
    if (!leaving) return
    const h = setTimeout(() => setMsg(null), tokenMs('--motion-slide', 280))
    return () => clearTimeout(h)
  }, [leaving])

  const value = useMemo(() => show, [show])
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {msg && (
          <div className={`toast${leaving ? ' is-leaving' : ''}`} key={msg.id}>
            <span>{msg.text}</span>
            {msg.action && (
              <button
                type="button"
                className="btn btn-link"
                onClick={() => {
                  msg.action?.run()
                  hide()
                }}
              >
                {msg.action.label}
              </button>
            )}
            <button type="button" className="btn-icon" aria-label={t('toast.close')} onClick={hide}>
              ×
            </button>
          </div>
        )}
      </div>
    </Ctx.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
  return useContext(Ctx)
}
