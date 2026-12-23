class HostDisabler {
  /**
   * @param {object} options - the collaborators.
   * @param {object} options.engine - the SSH engine.
   * @param {object} [options.store] - the host entry store (`entryStore`).
   * @param {object} [options.shells] - the persistent-shell manager.
   * @param {object} [options.forwards] - live forwards.
   * @param {object} [options.savedForwards] - saved tunnels.
   * @param {object} [options.reverseForwards] - reverse tunnels.
   * @param {object} [options.watches] - the change-watch registry (or a getter).
   * @param {object} [options.terminals] - the remote-terminal router (or a getter).
   * @param {object} [options.logger] - logger.
   */
  constructor(options = {}) {
    this.engine = options.engine;
    this.store = options.store;
    this.shells = options.shells;
    this.forwards = options.forwards;
    this.savedForwards = options.savedForwards;
    this.reverseForwards = options.reverseForwards;
    this.watches = options.watches;
    this.terminals = options.terminals;
    this.logger = options.logger;
  }
  /** Resolve a collaborator that may be a getter (the terminal router is built later). */
  #resolve(value) {
    try {
      return typeof value === "function" ? value() : value;
    } catch {
      return void 0;
    }
  }
  /**
   * Whether the alias is an editable store entry.
   *
   * Both kinds of host have a switch now; this only answers "is there a record
   * here that edit/delete may touch", which the disable path itself does not
   * need — it just persists through the store, whichever section applies.
   */
  isStoreHost(alias) {
    try {
      return this.store?.find?.(alias) !== void 0;
    } catch {
      return false;
    }
  }
  /**
   * What switching this host off would interrupt, right now.
   *
   * Read from the live managers, never from a cached copy: the confirm dialog's
   * whole value is that its numbers are about the moment of the click.
   *
   * @param {string} alias - host alias.
   * @returns {HostResources} the counts.
   */
  counts(alias) {
    const watches = this.#resolve(this.watches);
    const terminals = this.#resolve(this.terminals);
    const countIn = (list, field = "alias") => {
      try {
        return (list ?? []).filter((entry) => entry?.[field] === alias).length;
      } catch {
        return 0;
      }
    };
    const savedRows = (() => {
      try {
        return this.savedForwards?.list?.() ?? [];
      } catch {
        return [];
      }
    })();
    return {
      connections: this.engine?.pool?.has?.(alias) === true ? 1 : 0,
      inFlight: this.engine?.hostAborts?.get?.(alias)?.size ?? 0,
      shells: countIn(this.shells?.list?.()),
      forwards: countIn(this.forwards?.list?.()),
      savedForwards: countIn(savedRows),
      reverseForwards: countIn(this.reverseForwards?.list?.()),
      watches: countIn(watches?.targets?.()),
      terminals: (() => {
        if (terminals?.handles === void 0) return 0;
        let count = 0;
        for (const handle of terminals.handles) {
          if (handle?.alias === alias) count += 1;
        }
        return count;
      })()
    };
  }
  /**
   * Switch one host off.
   *
   * @param {string} alias - host alias.
   * @returns {{alias: string, enabled: false, before: HostResources, closed: object}} the report.
   * @throws {Error} when the intent cannot be persisted (nothing is torn down then).
   */
  disable(alias) {
    const target = String(alias);
    const before = this.counts(target);
    this.store?.setHostEnabled?.(target, false);
    this.engine?.setHostDisabled?.(target, true);
    const closed = {
      aborted: 0,
      shells: 0,
      forwards: 0,
      reverseForwards: 0,
      watches: 0,
      terminals: 0,
      connection: false
    };
    try {
      closed.aborted = this.engine?.abortHost?.(target) ?? 0;
    } catch (error) {
      this.#warn("abort", target, error);
    }
    try {
      closed.shells = this.shells?.close?.(target) ?? 0;
    } catch (error) {
      this.#warn("shells", target, error);
    }
    try {
      closed.forwards = this.savedForwards !== void 0 ? this.savedForwards.closeAlias?.(target) ?? 0 : this.forwards?.closeForAlias?.(target, "host switched off") ?? 0;
    } catch (error) {
      this.#warn("forwards", target, error);
    }
    try {
      closed.reverseForwards = this.reverseForwards?.closeForAlias?.(target, "host switched off") ?? 0;
    } catch (error) {
      this.#warn("reverse forwards", target, error);
    }
    try {
      closed.watches = this.#resolve(this.watches)?.closeForAlias?.(target) ?? 0;
    } catch (error) {
      this.#warn("watchers", target, error);
    }
    try {
      closed.terminals = this.#resolve(this.terminals)?.closeForAlias?.(target) ?? 0;
    } catch (error) {
      this.#warn("terminals", target, error);
    }
    try {
      const pooled = this.engine?.pool?.has?.(target) === true;
      this.engine?.forget?.(target);
      closed.connection = pooled;
    } catch (error) {
      this.#warn("connection", target, error);
    }
    this.logger?.info?.(`ssh-workspace: host ${target} switched off (${closed.aborted} command(s), ${closed.shells} shell(s), ${closed.forwards + closed.reverseForwards} forward(s), ${closed.watches} watch(es), ${closed.terminals} terminal(s))`);
    return { alias: target, enabled: false, before, closed };
  }
  /**
   * Switch one host back on.
   *
   * Deliberately does NOT dial: the power switch is a permission, not a
   * connection. The host connects on first use, or when its own auto-connect
   * intent is set — the two existing routes keep that distinction.
   *
   * @param {string} alias - host alias.
   * @returns {{alias: string, enabled: true}} the report.
   */
  enable(alias) {
    const target = String(alias);
    this.store?.setHostEnabled?.(target, true);
    this.engine?.setHostDisabled?.(target, false);
    this.logger?.info?.(`ssh-workspace: host ${target} switched on`);
    return { alias: target, enabled: true };
  }
  #warn(what, alias, error) {
    this.logger?.warn?.(`ssh-workspace: switching ${alias} off could not close its ${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
export {
  HostDisabler
};
