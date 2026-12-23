export {
  createTabStore,
  openTabs,
  panelOwners,
}

function createTabStore () {
  const sessions = new Map()
  function entryOf (sessionId) {
    let entry = sessions.get(sessionId)
    if (entry === undefined) {
      entry = { paths: [], active: '', drafts: new Map(), listeners: new Set() }
      sessions.set(sessionId, entry)
    }
    return entry
  }
  function emit (entry) {
    for (const listener of [...entry.listeners]) listener()
  }
  return {
    list (sessionId) { return entryOf(sessionId).paths.slice() },
    active (sessionId) { return entryOf(sessionId).active },
    open (sessionId, path) {
      if (path === '') return
      const entry = entryOf(sessionId)
      const added = entry.paths.includes(path) !== true
      if (added) entry.paths.push(path)
      const moved = entry.active !== path
      if (moved) entry.active = path
      if (added || moved) emit(entry)
    },
    activate (sessionId, path) {
      const entry = entryOf(sessionId)
      if (entry.paths.includes(path) !== true || entry.active === path) return
      entry.active = path
      emit(entry)
    },
    /**
     * Remove one tab and return the path to show next: the right
     * neighbour, or the left one when the last tab closes.
     */
    close (sessionId, path) {
      const entry = entryOf(sessionId)
      const at = entry.paths.indexOf(path)
      if (at < 0) return entry.active
      entry.paths.splice(at, 1)
      entry.drafts.delete(path)
      if (entry.active === path) entry.active = entry.paths[Math.min(at, entry.paths.length - 1)] ?? ''
      emit(entry)
      return entry.active
    },
    draft (sessionId, path) { return entryOf(sessionId).drafts.get(path) ?? null },
    /**
     * Remember a tab's dirty draft, or forget it (`null`) once back in
     * sync; a kept clean draft would wrongly win on the next switch.
     */
    remember (sessionId, path, draft) {
      if (path === '') return
      const entry = entryOf(sessionId)
      const had = entry.drafts.has(path)
      if (draft === null) entry.drafts.delete(path)
      else entry.drafts.set(path, draft)
      if (had !== entry.drafts.has(path)) emit(entry)
    },
    subscribe (sessionId, listener) {
      const entry = entryOf(sessionId)
      entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener) }
    },
  }
}

const openTabs = createTabStore()

/**
 * The one panel a session may have on screen per surface. Each preview's
 * edit button mounts a panel, so a newer mount closes the older one;
 * drafts survive in the tab store. Separate surfaces (preview vs inline
 * conversation view) may coexist; `surface` defaults to 'preview'.
 */
const panelOwners = new Map()
