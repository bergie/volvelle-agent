/**
 * volvelle-agent - Volvelle agent harness integration graph
 * SPDX-License-Identifier: EUPL-1.2
 *
 * agent/Fulfill — the chain bookkeeping (§7.6): items landing in the
 * reader bundle's read-later/new/ are matched against the outstanding
 * fetch entries by the agent-side URL fingerprint (§9) — matching is
 * bookkeeping, not inference. The first matching fulfillment marks the
 * entry fulfilled and derives the parent run's ONE follow-up agent/review
 * job (scope read-later, ref the parent run id), subject to the depth
 * budget (§7.6, DEFAULT 2): beyond it the material waits for the ordinary
 * watermark review. User-originated fetches are never ledgered as
 * outstanding, so they never match and never derive — a hostile page
 * cannot trigger a chain by mentioning a URL.
 *
 * Follow-up jobs are enqueued by the integration graph, never requested
 * by the model: the model's only lever is the fetch itself. This
 * component is agent-graph glue (the A19 deviation rule) — the ledger,
 * the outstanding state, and the depth walk are host-internal (INV-6).
 *
 * deps: fs (the reader working root — drains read-later/new), state,
 * readLedger (the ledger rows), agentFs (the agent working root —
 * enqueues follow-ups), chainDepth, log.
 */

// @ts-check
import { Component } from "@noflo/assembly";

import {
  ERR_BAD_INPUT,
  ERR_PARSE,
  errorEnvelope,
} from "../../lib/err.js";
import { urlFingerprint } from "../../lib/ids.js";
import { registrableDomain } from "../../lib/domain.js";
import { parseMsgFile, serializeMsgFile } from "../../lib/msgfile.js";
import { nextSeq } from "../../lib/spool.js";
import { NodeFs } from "../../lib/node-fs.js";

/**
 * The Process API input handle: activation data availability and reads.
 *
 * @typedef {{ hasData(port: string): boolean, getData(port: string): any }} ProcessInput
 */

/**
 * The chain depth of a run from the ledger's parent pointers (§7.6):
 * root runs sit at depth 0; each derived run adds one.
 *
 * @param {string} runId
 * @param {Record<string, string | number>[]} rows
 * @returns {number} the depth, or -1 when the run is unknown to the ledger
 */
export function chainDepth(runId, rows) {
  let current = runId;
  let depth = 0;
  for (;;) {
    const row = rows.find((candidate) => candidate.run_id === current);
    if (row === undefined) return depth === 0 ? -1 : depth;
    const parent = typeof row.parent_run_id === "string" ? row.parent_run_id : "";
    if (parent === "") return depth;
    depth += 1;
    current = parent;
    if (depth > 64) return depth; // a cycle guard; the ledger is acyclic by construction
  }
}

/**
 * @param {{ fs?: import("../../lib/fs-port.js").FsPort, agentFs?: import("../../lib/fs-port.js").FsPort, state: import("../../lib/state.js").State, readLedger: () => Record<string, string | number>[], chainDepth?: number, log?: (line: string) => void }} env
 * @returns {Component}
 */
export function createComponent(env) {
  if (env === undefined || env.state === undefined || env.readLedger === undefined) {
    throw new Error("agent/Fulfill needs the state and readLedger deps");
  }
  /** @type {import("../../lib/fs-port.js").FsPort} */
  const fs = env.fs ?? new NodeFs();
  /** @type {import("../../lib/fs-port.js").FsPort} */
  const agentFs = env.agentFs ?? fs;
  const state = env.state;
  const readLedger = env.readLedger;
  const budget = env.chainDepth ?? 2;
  const log = env.log ?? (() => {});

  class Fulfill extends Component {
    constructor() {
      super({
        description:
          "Matches read-later arrivals against outstanding fetches and derives chain follow-ups (side effects: consumes read-later items, writes spool jobs and state)",
        icon: "link",
        inPorts: {
          poll: { datatype: "bang", description: "Match one pass over read-later/new" },
        },
        outPorts: {
          derived: {
            datatype: "object",
            description: "One map per derived follow-up: ref, url, depth",
          },
          fulfilled: {
            datatype: "string",
            description: "The url_hash of each matched, marked entry",
          },
          error: {
            datatype: "array",
            description: "Standard error envelope [code, source, message]",
          },
          count: {
            datatype: "number",
            description: "Items left pending in read-later/new after the pass",
          },
        },
      });
    }

    /**
     * @param {ProcessInput} input
     * @param {{ done(): void, sendDone(map?: Record<string, unknown>): void }} output
     */
    processMessage(input, output) {
      if (!input.hasData("poll")) return;
      input.getData("poll");
      const rows = readLedger?.() ?? [];
      const dir = "read-later/new";
      /** @type {Record<string, unknown>[]} */
      const derived = [];
      /** @type {string[]} */
      const fulfilled = [];
      /** @type {[number, string, string][]} */
      const errors = [];
      for (const filename of fs.listFiles(dir)) {
        const path = `${dir}/${filename}`;
        const bytes = fs.read(path);
        if (bytes === null) continue;
        const parsed = parseMsgFile(bytes, "agent/Fulfill");
        if (!parsed.ok) {
          // a malformed item is consumed and reported — it cannot loop
          fs.remove(path);
          errors.push(errorEnvelope(ERR_PARSE, "agent/Fulfill", parsed.reason));
          continue;
        }
        const url = parsed.value.headers.url ?? parsed.value.body.url;
        if (typeof url !== "string" || url === "") {
          // a user-originated or URL-less item: nothing to match — the
          // ordinary review consumes it, never a derivation (§7.6)
          continue;
        }
        const hash = urlFingerprint(url);
        const entry = state.outstanding(hash);
        if (entry === null || entry.fulfilled === true) {
          // a user-originated fulfillment (§8.1 E1′): the item matched no
          // agent outstanding entry, so its URL warmed the domain — the
          // user's tap is the promotion. Agent-stamped fetches never
          // reach this branch: they matched above and never warm.
          if (entry === null) {
            const domain = registrableDomain(url);
            if (domain !== null) state.warmUserUrl(domain, hash);
          }
          continue;
        }
        state.markFulfilled(hash);
        fulfilled.push(hash);
        const parent = entry.run_id;
        if (state.derived(parent)) continue; // one follow-up per parent run, first match wins
        const depth = chainDepth(parent, rows);
        if (depth < 0) continue; // the parent is unknown to the ledger — no derivation
        if (depth >= budget) {
          // beyond the depth budget no derived job is enqueued: the
          // material waits for the ordinary watermark review (§7.6)
          log(`agent: chain depth ${depth} at the budget — no follow-up for ${parent}`);
          continue;
        }
        state.markDerived(parent);
        const seq = nextSeq(agentFs, "spool/in/agent");
        const job = {
          schema: "agent/review",
          id: seq,
          ref: parent,
          scope: "read-later",
          reason: entry.reason,
          chain_root: entry.chain_root,
        };
        const serialized = serializeMsgFile(job, {
          headerKeys: ["id", "schema", "ref", "scope", "reason", "chain_root"],
        });
        if (!serialized.ok) {
          errors.push(errorEnvelope(ERR_BAD_INPUT, "agent/Fulfill", serialized.reason));
          continue;
        }
        agentFs.write(`spool/in/agent/${seq}.msg`, new TextEncoder().encode(serialized.value));
        derived.push({ ref: parent, url, depth: depth + 1 });
      }
      // one send per activation: the events ride as arrays
      output.sendDone({
        ...(derived.length > 0 ? { derived } : {}),
        ...(fulfilled.length > 0 ? { fulfilled } : {}),
        ...(errors.length > 0 ? { error: errors } : {}),
        count: fs.listFiles(dir).length,
      });
    }
  }

  return new Fulfill();
}

/**
 * @returns {Component}
 */
export function getComponent() {
  return createComponent();
}
