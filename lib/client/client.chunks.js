/**
 * The boot chunk manifest: which chunks load at all, and in what order.
 *
 * The bundle is one `window.__ModuleLoader__.load({ id, factory })` and every
 * other part is a sibling chunk fetched with `require.async('./client.<name>.js')`.
 * Which of those load at boot, and which must arrive before which, used to be a
 * hand-written three-batch sequence inside `loadBootChunks()` plus a hand-written
 * republish list. Both were contract-by-memory: the comments in `client.js`
 * record three separate silent failures that came from forgetting one line in
 * them (a glyph that drew nothing, an empty `viewBox`, a `fetchJson` that was a
 * no-op) — none of them raised an error.
 *
 * So the order is declared here instead, as data, and read at run time:
 *
 *   - `borrows` names every name the chunk reads off the bundle's exports. A
 *     chunk that reads nothing declares `[]`; a chunk that reads a glyph, a
 *     route table or a viewBox names it.
 *   - `after` names the chunks that must be PUBLISHED before this one is even
 *     fetched. It is the ordering half of `borrows`: if you borrow a name that
 *     lives in another boot chunk, that chunk belongs in `after`.
 *   - `boot: true` marks the entries the page loads; `boot: false` marks a chunk
 *     a gesture fetches (the panel's audit tab and port-forward area). Lazy
 *     entries are declared for the same reason the boot ones are — their borrows
 *     are checked against the source — but they carry no ordering: `after` is
 *     empty, and `bootLevels()` ignores them.
 *
 * `bootLevels()` turns `after` into batches (Kahn levels) and `unmetBorrows()`
 * is the tripwire the loader runs before each batch: a borrowed name that is
 * still `undefined` on the exports means its provider has not arrived, which is
 * reported instead of silently handing the chunk a stand-in forever.
 *
 * Why a chunk and not a constant in the bundle: the loader cannot read a chunk
 * before it fetches it, so the order has to be data the page can fetch first.
 * That is this file. Why not a build step: there is none, on purpose (see
 * `docs/FF/README.md`). `node scripts/client-map.mjs --check-deps` cross-checks
 * every declaration here against the chunk's own source, so the two cannot
 * drift without a red check.
 */

window.__ModuleLoader__.load({
  id: '@shiqyka/dsh-ssh-workspace',
  chunk: 'client.chunks.js',
  factory: () => {
    const module = { exports: {} }

    /**
     * The boot chunks, as declarations rather than as a load sequence.
     *
     * `client.marks.js` is the only entry with a real edge: it decorates rows
     * with the remote mark, and the mark's `viewBox`, the row selector, the
     * row-kind reader and the status fetch are all owned by other boot chunks —
     * the four names it reads through `require` at call time. Everything else
     * borrows nothing, so it sits in the first batch.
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
        ]),
        after: Object.freeze(['client.kernel.js', 'client.icons.js']),
      }),
      // ---- Lazy chunks, declared for the same reason as the boot set
      //
      // `boot: false` means "fetched by a gesture, not by the page load": the
      // panel's audit tab and port-forward area. Nothing here is an ordering
      // fact — the gesture decides when — so `after` stays empty and
      // `bootLevels()` skips them. What the entry buys is the same check the
      // boot entries get: the borrows a reader sees here are the names the chunk
      // actually reads, and `--check-deps` fails when they drift. Adding a chunk
      // therefore needs this entry and its `CHUNK` constant, never a hand-kept
      // sequence in the loader.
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
      // The background-jobs section of the hosts tab. It polls while the tab is
      // open, which is exactly the kind of code the page should not pay for
      // before someone opens that tab.
      'client.jobs.js': Object.freeze({
        boot: false,
        borrows: Object.freeze([]),
        after: Object.freeze([]),
      }),
    })

    /**
     * The boot chunks as batches that may be fetched together.
     *
     * A batch is everything whose `after` chunks are already in earlier batches,
     * in declaration order. Two chunks in one batch are fetched concurrently, so
     * neither may read a name the other owns — that is what the edges encode.
     *
     * Throws instead of guessing: an `after` that names an unknown chunk, and a
     * set of edges that cannot be satisfied (a cycle), are both authoring bugs
     * that a silent fallback would hide until a user noticed a missing glyph.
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
     * The names a chunk declares but the exports cannot serve yet.
     *
     * Run before the batch that contains `name` is fetched: a name that is
     * `undefined` on the exports has no provider yet, and a chunk that
     * destructured it would hold the stand-in for the life of the page. That was
     * the reported bug class, so it is reported rather than tolerated.
     *
     * The limit is stated where it matters rather than implied: a stand-in that
     * is a VALUE (the empty `viewBox`) is not `undefined` and cannot be told
     * apart from a real one here. For those, the declared order is the
     * guarantee — and `client.marks.js` carries a literal fallback so even a
     * wrong order draws a correct glyph.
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
