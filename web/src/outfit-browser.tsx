import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  useContextTarget,
} from "@redbamboo/ui"
import { apiFetch } from "@redbamboo/utility"
import { outfitEntitySubject, outfitTileEntries } from "./lib/outfit-tile-actions"

interface OutfitEntry {
  id: string
  name: string | null
  url: string
  prompt: string | null
  nsfw: boolean
  date: string | null
  active: boolean
}

interface OutfitPage {
  baseAvatarUrl: string
  currentOverride: string | null
  outfits: OutfitEntry[]
  hasMore: boolean
  total: number
  nsfwCount: number
}

interface OutfitReadiness {
  requirements: {
    id: string
    status: "met" | "unmet" | "unknown"
    evidence?: string
  }[]
}

interface Props {
  open: boolean
  onClose: () => void
  discussionId?: string | null
  agentId?: string | null
}

const PAGE_SIZE = 20
const API = "/api/apps/outfits"

function assetSrc(value: string): string {
  if (!value) return "/nova-avatar.png"
  if (value.startsWith("/") || value.includes("://")) return value
  return `/api/assets/${value.split("/").pop() ?? value}`
}

function relativeDate(iso: string | null): string {
  if (!iso) return ""
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return `${Math.max(0, mins)}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function OutfitBrowser({ open, onClose, discussionId, agentId }: Props) {
  const [outfits, setOutfits] = useState<OutfitEntry[]>([])
  const [meta, setMeta] = useState<{
    baseAvatarUrl: string
    currentOverride: string | null
    total: number
    nsfwCount: number
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [selecting, setSelecting] = useState<string | null>(null)
  const [showNsfw, setShowNsfw] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [generationStatus, setGenerationStatus] = useState<string | null>(null)
  // State, not a ref: the sentinel unmounts while loading and on every close,
  // so the observer must follow the element itself, not just hasMore.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  const offsetRef = useRef(0)
  const loadingMoreRef = useRef(false)

  const fetchPage = useCallback(async (pageOffset: number): Promise<OutfitPage> => {
    const query = new URLSearchParams({ offset: String(pageOffset), limit: String(PAGE_SIZE) })
    if (agentId) query.set("agentId", agentId)
    return apiFetch<OutfitPage>(`${API}?${query}`)
  }, [agentId])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchPage(0)
      .then((result) => {
        if (cancelled) return
        setMeta({
          baseAvatarUrl: result.baseAvatarUrl,
          currentOverride: result.currentOverride,
          total: result.total,
          nsfwCount: result.nsfwCount,
        })
        setOutfits(result.outfits)
        setHasMore(result.hasMore)
        offsetRef.current = result.outfits.length
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Could not load outfits")
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [fetchPage, open])

  useEffect(() => {
    if (!open) return
    const request = new AbortController()
    setGenerationStatus(null)
    apiFetch<OutfitReadiness>("/api/extensions/outfits/readiness", { signal: request.signal })
      .then(({ requirements }) => {
        if (request.signal.aborted) return
        const provider = requirements.find(({ id }) => id === "comfyui")
        if (provider?.status === "unmet") {
          const detail = provider.evidence || "Check the ComfyUI provider in Settings > Extensions."
          setGenerationStatus(detail === "Not installed"
            ? "New outfits need ComfyUI, which isn’t installed on this Leaf."
            : `New outfits need ComfyUI. ${detail}`)
        } else if (provider?.status !== "met") {
          setGenerationStatus("ComfyUI readiness is unknown.")
        }
      })
      .catch(() => {
        if (!request.signal.aborted) setGenerationStatus("ComfyUI readiness is unknown.")
      })
    return () => request.abort()
  }, [open])

  const loadMoreRef = useRef<() => void>(() => {})
  loadMoreRef.current = async () => {
    if (loadingMoreRef.current || !hasMore) return
    loadingMoreRef.current = true
    setLoadingMore(true)
    try {
      const result = await fetchPage(offsetRef.current)
      setOutfits((previous) => [...previous, ...result.outfits])
      setHasMore(result.hasMore)
      offsetRef.current += result.outfits.length
    } catch {
      setError("Could not load more outfits")
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }

  // Re-observing after each page re-reports the current intersection, so a
  // sentinel that is still visible (short page, NSFW filtered out) keeps loading.
  useEffect(() => {
    if (!sentinel || !hasMore) return
    const observer = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) loadMoreRef.current() },
      { rootMargin: "200px" },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [sentinel, hasMore, outfits.length])

  async function selectOutfit(outfit: OutfitEntry | null) {
    const key = outfit?.id ?? "__base__"
    setSelecting(key)
    setError(null)
    try {
      await apiFetch(`${API}/select`, {
        method: "POST",
        json: {
          outfitId: outfit?.id ?? null,
          discussionId,
          agentId,
        },
      })
      const selectedId = outfit?.id ?? null
      setMeta((previous) => previous ? { ...previous, currentOverride: selectedId } : previous)
      setOutfits((previous) => previous.map((entry) => ({ ...entry, active: entry.id === selectedId })))
      window.dispatchEvent(new Event("nova:avatar-changed"))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not select outfit")
    } finally {
      setSelecting(null)
    }
  }

  const baseActive = meta !== null && !outfits.some((outfit) => outfit.active)
  const filtered = outfits.filter((outfit) => outfit.active || showNsfw || !outfit.nsfw)
  // Counts cover the whole history, not just the pages scrolled in so far.
  const total = meta?.total ?? outfits.length
  const nsfwCount = meta?.nsfwCount ?? outfits.filter((outfit) => outfit.nsfw).length

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose() }}>
      <DialogContent
        data-modal="outfit-browser"
        aria-label="Browse outfits"
        motion="composed"
        className="overflow-hidden sm:!max-w-3xl"
      >
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-primary-a10">
              <i className="ph-bold ph-t-shirt text-lg text-primary" />
            </div>
            <div>
              <DialogTitle>Outfits</DialogTitle>
              <DialogDescription>
                {loading
                  ? "Loading outfit history…"
                  : `${total + 1} ${total === 0 ? "look" : "looks"} available`}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="-mx-5 -mb-5 min-h-0 overflow-y-auto border-t border-foreground-a10 px-5 pb-5 pt-4">
          {generationStatus && (
            <p className="mb-3 text-xs text-text-muted" role="status">{generationStatus}</p>
          )}
          {error && (
            <div className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400" role="alert">
              {error}
            </div>
          )}
          {loading ? (
            <div className="flex items-center justify-center py-8 text-text-muted text-sm">
              <i className="ph-bold ph-spinner animate-spin mr-2" /> Loading...
            </div>
          ) : (
            <>
              {nsfwCount > 0 && (
                <div className="flex items-center gap-2 mb-3">
                  <button
                    type="button"
                    onClick={() => setShowNsfw((value) => !value)}
                    aria-pressed={showNsfw}
                    className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring ${
                      showNsfw
                        ? "bg-rose-500/20 text-rose-400 hover:bg-rose-500/30"
                        : "bg-overlay-6 text-text-muted hover:bg-overlay-10"
                    }`}
                  >
                    <i className={`ph-bold ${showNsfw ? "ph-eye" : "ph-eye-slash"} text-[10px]`} />
                    Show NSFW
                    <span className="text-[10px] opacity-60">({nsfwCount})</span>
                  </button>
                </div>
              )}
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
                <OutfitTile
                  base
                  active={baseActive}
                  busy={selecting !== null}
                  onUse={() => selectOutfit(null)}
                  type="button"
                  onClick={() => selectOutfit(null)}
                  aria-pressed={baseActive}
                  className={`group relative aspect-[3/4] overflow-hidden rounded-xl outline-none transition-[transform,box-shadow] hover:scale-[1.015] focus-visible:ring-1 focus-visible:ring-ring ${
                    baseActive ? "ring-2 ring-primary" : ""
                  }`}
                >
                  <img
                    src={meta?.baseAvatarUrl ?? "/nova-avatar.png"}
                    alt="Base avatar"
                    className="w-full h-full object-cover object-top"
                    loading="lazy"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2">
                    <span className="text-[10px] text-white font-medium">Base</span>
                  </div>
                  {selecting === "__base__" && <SpinnerOverlay />}
                  {baseActive && <ActiveBadge />}
                </OutfitTile>

                {filtered.map((outfit) => (
                  <OutfitTile
                    base={false}
                    entity={outfit}
                    active={outfit.active}
                    busy={selecting !== null}
                    onUse={() => selectOutfit(outfit)}
                    type="button"
                    key={outfit.id}
                    onClick={() => selectOutfit(outfit)}
                    aria-pressed={outfit.active}
                    className={`group relative aspect-[3/4] overflow-hidden rounded-xl outline-none transition-[transform,box-shadow] hover:scale-[1.015] focus-visible:ring-1 focus-visible:ring-ring ${
                      outfit.active ? "ring-2 ring-primary" : ""
                    }`}
                    title={outfit.prompt ?? undefined}
                  >
                    <img
                      src={assetSrc(outfit.url)}
                      alt={outfit.name ?? "Outfit"}
                      className="w-full h-full object-cover object-top"
                      loading="lazy"
                      onError={(event) => { event.currentTarget.src = "/nova-avatar.png" }}
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-2">
                      <div className="text-[10px] text-white font-medium truncate">{outfit.name ?? "Outfit"}</div>
                      <div className="text-[9px] text-white/60">{relativeDate(outfit.date)}</div>
                    </div>
                    {outfit.nsfw && (
                      <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-rose-500/80 text-[8px] text-white font-bold">
                        NSFW
                      </div>
                    )}
                    {selecting === outfit.id && <SpinnerOverlay />}
                    {outfit.active && <ActiveBadge />}
                  </OutfitTile>
                ))}

                {filtered.length === 0 && (
                  <div className="col-span-2 sm:col-span-3 flex items-center justify-center py-8 text-text-muted text-xs">
                    {nsfwCount > 0 && !showNsfw
                      ? "All outfits are NSFW. Toggle the filter to see them."
                      : "No outfit changes yet."}
                  </div>
                )}
              </div>
              <div ref={setSentinel} className="h-px" />
              {loadingMore && (
                <div className="flex items-center justify-center py-4 text-text-muted text-sm">
                  <i className="ph-bold ph-spinner animate-spin mr-2" /> Loading more...
                </div>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * A look's tile: a plain button that registers its Leaf context menu (inert when
 * the preference is off). History tiles register as `outfit` entities.
 */
function OutfitTile({ base, entity, active, busy, onUse, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  base: boolean
  entity?: { id: string; name: string | null }
  active: boolean
  busy: boolean
  onUse: () => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  useContextTarget(
    ref,
    () => outfitTileEntries({ base, active, busy, onUse }),
    entity ? { kind: "entity", subject: outfitEntitySubject(entity) } : {},
  )
  return <button ref={ref} {...props} />
}

function SpinnerOverlay() {
  return (
    <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
      <i className="ph-bold ph-spinner animate-spin text-white" />
    </div>
  )
}

function ActiveBadge() {
  return (
    <div className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-primary flex items-center justify-center">
      <i className="ph-bold ph-check text-[10px] text-white" />
    </div>
  )
}
