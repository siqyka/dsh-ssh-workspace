/**
 * The boot chunk manifest: which chunks load at all, and in what order.
 *
 * Every non-entry part is a sibling chunk fetched with
 * `require.async('./client.<name>.js')`. The order was once a hand-written
 * sequence and republish list in `loadBootChunks()`; forgetting a line caused
 * silent failures (an empty glyph/viewBox, a no-op `fetchJson`). So order is
 * declared here as data:
 *
 *   - `borrows` names every name the chunk reads off the bundle's exports.
 *   - `after` names chunks that must be PUBLISHED before this one is fetched;
 *     if you borrow a name from another boot chunk, it belongs in `after`.
 *   - `boot: true` entries load at boot; `boot: false` chunks are fetched by a
 *     gesture (panel audit tab, port-forward area) and carry no ordering.
 *
 * `bootLevels()` turns `after` into Kahn batches; `unmetBorrows()` is the
 * loader's pre-batch tripwire. This file is a chunk rather than a bundle
 * constant because the loader cannot read order until it fetches it.
 * `node scripts/check/client-map.mjs --check-deps` cross-checks every declaration
 * against the chunk source.
 */

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.chunks.js',
  factory: () => {
    const module = { exports: {} }

    /**
     * Boot chunks as declarations rather than a load sequence. `client.marks.js`
     * is the only entry with a real edge: its viewBox, `API`, status fetch, row
     * selector, row-kind reader and spelling repair live in other boot chunks
     * and are read through `require` at call time.
     */
    const CHUNKS = Object.freeze({
      'client.kernel.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.icons.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.locale.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.styles.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.queue.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.selection.js': Object.freeze({
        boot: true,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.marks.js': Object.freeze({
        boot: true,
        // Read through `require` at CALL time, never destructured: see the
        // comment on `bundle` in that chunk. They still have to be published
        // before its first call, so the edges below are real.
        borrows: Object.freeze([
          'API',
          'fetchJson',
          'TREE_ROW_SELECTOR',
          'rowReferenceKind',
          'REMOTE_MARK_VIEWBOX',
          'unfoldRemoteSpelling',
        ]),
        after: Object.freeze(['client.kernel.js', 'client.icons.js']),
      }),
      // ---- Lazy chunks, declared for the same reason as the boot set
      //
      // `boot: false`: fetched by a gesture, not page load. No ordering is
      // implied (`after` empty; `bootLevels()` skips them). The entry buys the
      // same `--check-deps` borrow check as boot entries; adding a chunk needs
      // this entry and its `CHUNK` constant, never a hand-kept loader sequence.
      'client.forwards.js': Object.freeze({
        boot: false,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
      'client.panel-audit.js': Object.freeze({
        boot: false,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
    })

    /**
     * Boot chunks as batches that may be fetched together: everything whose
     * `after` chunks are in earlier batches, in declaration order. Chunks in one
     * batch are fetched concurrently, so neither may read a name the other owns.
     * Unknown `after` names and cycles throw rather than hide an authoring bug.
     *
     * @param {object} chunks - the table above (or a synthetic one in tests).
     * @returns {string[][]} chunk file names, batch by batch.
     */
    function bootLevels (chunks) {
      // Only the boot set is ordered here. A lazy chunk is fetched by the
      // gesture that opens it, so an `after` edge on one would be a claim about a
      // moment that has no definition; `--check-deps` rejects it instead of
      // letting this function invent an order for it.
      const names = Object.keys(chunks).filter((name) => chunks[name].boot !== false)
      for (const name of names) {
        const entry = chunks[name]
        for (const dependency of entry.after ?? []) {
          if (!Object.prototype.hasOwnProperty.call(chunks, dependency)) {
            throw new Error(`chunk manifest: ${name} declares an unknown dependency ${dependency}`)
          }
        }
      }
      const placed = new Set()
      const levels = []
      while (placed.size < names.length) {
        const level = names.filter((name) => !placed.has(name) &&
          (chunks[name].after ?? []).every((dependency) => placed.has(dependency)))
        if (level.length === 0) {
          const waiting = names.filter((name) => !placed.has(name))
          throw new Error(`chunk manifest: the boot order has a cycle between ${waiting.join(', ')}`)
        }
        for (const name of level) placed.add(name)
        levels.push(level)
      }
      return levels
    }

    /**
     * Borrowed names a chunk declares but the exports cannot serve yet. A
     * name that is `undefined` has no provider yet, and a chunk that
     * destructured it would hold a stand-in for the life of the page, so it is
     * reported rather than tolerated. A stand-in that is a VALUE (empty
     * `viewBox`) cannot be told apart here; declared order is the guarantee,
     * and `client.marks.js` carries a literal fallback.
     *
     * @param {string} name - chunk file name.
     * @param {object} chunks - the table above.
     * @param {object} published - the bundle's `module.exports`.
     * @returns {string[]} borrowed names that are still missing.
     */
    function unmetBorrows (name, chunks, published) {
      const entry = chunks[name]
      if (entry === undefined) return []
      return (entry.borrows ?? []).filter((borrow) => published === undefined || published[borrow] === undefined)
    }

    module.exports = { CHUNKS, bootLevels, unmetBorrows }
    return module.exports
  },
})
