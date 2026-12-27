/**
 * volvelle-agent - Volvelle agent harness integration graph
 * SPDX-License-Identifier: EUPL-1.2
 *
 * agent/Execute — the graph's hand-off to the harness (AD13): one poll
 * drains the agent spool route (lib/cycle.js — the same cycle the CLI
 * daemon runs, so the ledger is written exactly once per job) and emits
 * the ledgered rows. This component is the agent-specific glue the A19
 * deviation rule covers: it calls the harness directly instead of
 * composing from audited components, because the run lifecycle needs the
 * job's raw spool bytes (submission fingerprints) that a decoded-record
 * drain cannot preserve. It restricts the agent's own graphs to NoFlo
 * hosts — acceptable for a companion-only subsystem.
 *
 * The harness deps (fs, state, collector, engine, schemas, prompts,
 * place, identity) are injected at registration; the graph carries no
 * configuration of its own.
 */

// @ts-check
import { Component } from "@noflo/assembly";

import { cycle } from "../../lib/cycle.js";

/**
 * The Process API input handle: activation data availability and reads.
 *
 * @typedef {{ hasData(port: string): boolean, getData(port: string): any }} ProcessInput
 */

/**
 * @param {import("../../lib/cycle.js").CycleDeps} deps
 * @returns {Component}
 */
export function createComponent(deps) {
  class Execute extends Component {
    constructor() {
      super({
        description:
          "Runs one agent drain cycle: spool jobs in, ledger rows out (side effects: consumes spool files, writes ledger and scratch)",
        icon: "play",
        inPorts: {
          poll: { datatype: "bang", description: "Drain one cycle" },
        },
        outPorts: {
          row: {
            datatype: "object",
            description: "One ledgered run row per completed run",
          },
          count: {
            datatype: "object",
            description: "Cycle summary: taken, malformed, runs",
          },
          drained: {
            datatype: "object",
            description: "The cycle completed (null bang) — polls the egress relay lines",
          },
          error: {
            datatype: "object",
            description: "The exception a failed cycle raised",
          },
        },
      });
    }

    /**
     * @param {ProcessInput} input
     * @param {{ done(): void, sendDone(map?: Record<string, unknown>): void }} output
     */
    async processMessage(input, output) {
      if (!input.hasData("poll")) return;
      input.getData("poll");
      try {
        const summary = await cycle(deps);
        for (const row of summary.recorded) output.send({ row });
        // the egress lines poll only after a cycle: the runs just staged
        // their notify requests and fetch jobs
        output.sendDone({
          count: { taken: summary.taken, malformed: summary.malformed, runs: summary.runs },
          drained: null,
        });
      } catch (error) {
        output.sendDone({ error: /** @type {Error} */ (error) });
      }
    }
  }

  return new Execute();
}

/**
 * @param {import("../../lib/cycle.js").CycleDeps} deps
 * @returns {Component}
 */
export function getComponent(deps) {
  return createComponent(deps);
}
