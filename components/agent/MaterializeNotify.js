/**
 * volvelle-agent - Volvelle agent harness integration graph
 * SPDX-License-Identifier: EUPL-1.2
 *
 * agent/MaterializeNotify — consumes the agent's platform/notify requests
 * from its own spool/out/notify route and materializes them into the
 * host's notify/new/ Maildir (notifications.md §2, SPEC.md §7.3 phase 3).
 * The agent never writes notify/ itself; this component is the graph's
 * materialization duty. The mechanical duties applied here:
 *
 *   - level validation — one of info|warn|error (urgency normalization's
 *     local-system row; protocol-indicator mapping is the comms stack's
 *     ingress, not the agent's)
 *   - id grammar — the agent's request ids, never a path (traversal-safe)
 *   - the 2048-byte message cap, through the spool serializer
 *   - collision honesty — an existing notification file refuses, never
 *     silently overwrites
 *
 * Rate limits and the sys/alert global modes gate the attention actuator,
 * which the agent never touches; visual surfaces dedup by id on consume.
 * This component is agent-graph glue (the A19 deviation rule) for the
 * same reason as agent/Execute: the request's headers and body must pass
 * through with spool-grammar fidelity.
 */

// @ts-check
import { Component } from "@noflo/assembly";

import { coerceMap } from "../../lib/bytes.js";
import {
  ERR_BAD_INPUT,
  errorEnvelope,
  errorFromException,
} from "../../lib/err.js";
import { MSG_MAX_BYTES, serializeMsgFile } from "../../lib/msgfile.js";
import { NodeFs } from "../../lib/node-fs.js";

/**
 * The Process API input handle: activation data availability and reads.
 *
 * @typedef {{ hasData(port: string): boolean, getData(port: string): any }} ProcessInput
 */

const LEVELS = ["info", "warn", "error"];

/**
 * @param {{ fs?: import("../../lib/fs-port.js").FsPort }} [env]
 * @returns {Component}
 */
export function createComponent(env = {}) {
  /** @type {import("../../lib/fs-port.js").FsPort} */
  const fs = env.fs ?? new NodeFs();

  class MaterializeNotify extends Component {
    constructor() {
      super({
        description:
          "Materializes a platform/notify request into notify/new (side effects: writes notification files)",
        icon: "bell",
        inPorts: {
          record: {
            datatype: "object",
            description: "The decoded notify request record",
          },
        },
        outPorts: {
          file: {
            datatype: "string",
            description: "Path of the materialized notification",
          },
          error: {
            datatype: "array",
            description: "Standard error envelope [code, source, message]",
          },
        },
      });
    }

    /**
     * @param {ProcessInput} input
     * @param {{ done(): void, sendDone(map?: Record<string, unknown>): void }} output
     */
    processMessage(input, output) {
      if (!input.hasData("record")) return;
      const coerced = coerceMap(
        input.getData("record"),
        "agent/MaterializeNotify",
      );
      if (!coerced.ok) return output.sendDone({ error: coerced.error });
      const record = { ...coerced.value };
      delete record.seq;
      const level = record.level;
      if (typeof level !== "string" || !LEVELS.includes(level)) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "agent/MaterializeNotify",
            `level must be one of ${LEVELS.join("|")}`,
          ),
        });
      }
      const id = record.id;
      if (typeof id !== "string" || !/^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/.test(id)) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "agent/MaterializeNotify",
            "id must be the agent's request id grammar",
          ),
        });
      }
      for (const field of ["source", "title", "ts"]) {
        if (typeof record[field] !== "string" || record[field] === "") {
          return output.sendDone({
            error: errorEnvelope(
              ERR_BAD_INPUT,
              "agent/MaterializeNotify",
              `${field} is required`,
            ),
          });
        }
      }
      const serialized = serializeMsgFile(record, {
        // the notify grammar's header set (notifications.md §2): level,
        // source, title, ts, and the optional action ride as headers
        headerKeys: ["id", "schema", "level", "source", "ts", "title", "action"],
      });
      if (!serialized.ok) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "agent/MaterializeNotify",
            serialized.reason,
          ),
        });
      }
      if (serialized.value.length > MSG_MAX_BYTES) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "agent/MaterializeNotify",
            `notification is ${serialized.value.length} bytes, limit ${MSG_MAX_BYTES}`,
          ),
        });
      }
      const path = `notify/new/${id}.msg`;
      try {
        if (fs.read(path) !== null) {
          return output.sendDone({
            error: errorEnvelope(
              ERR_BAD_INPUT,
              "agent/MaterializeNotify",
              `notification ${id} already exists`,
            ),
          });
        }
        fs.write(path, new TextEncoder().encode(serialized.value));
      } catch (error) {
        return output.sendDone({
          error: errorFromException(
            /** @type {Error} */ (error),
            "agent/MaterializeNotify",
          ),
        });
      }
      output.sendDone({ file: path });
    }
  }

  return new MaterializeNotify();
}

/**
 * @returns {Component}
 */
export function getComponent() {
  return createComponent();
}
