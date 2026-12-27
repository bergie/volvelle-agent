/**
 * volvelle-agent - Volvelle agent harness integration graph
 * SPDX-License-Identifier: EUPL-1.2
 *
 * mailbox/Watch — drains plaintext <seq>.msg job files from a spool route
 * and emits them as decoded records. One file per poll; `empty` (true)
 * when the route has no pending files. Malformed files and wrong-schema
 * jobs are consumed (deleted) and reported through the error envelope, so
 * they cannot loop the route.
 *
 * Spool contract: docs/components.md §4; layout per docs/utility.md §7.6
 * (volvelle repository). Ported verbatim from volvelle-gateway
 * components/mailbox/Watch.js onto the same Assembly Line Component base,
 * with one agent-graph delta (the A19 recorded-deviation rule): a `side`
 * control selects the route's spool half — `out` (the gateway DEFAULT)
 * or `in`, because the agent's run jobs arrive on spool/in/agent while
 * its egress relays drain spool/out routes.
 *
 * The filesystem port is injectable for tests (lib/fs-port.js MemoryFs)
 * and defaults to real files (lib/node-fs.js).
 */

// @ts-check
import { Component } from "@noflo/assembly";

import { ERR_BAD_INPUT, ERR_PARSE, errorEnvelope } from "../../lib/err.js";
import { parseMsgFile } from "../../lib/msgfile.js";
import { NodeFs } from "../../lib/node-fs.js";

/**
 * The Process API input handle: activation data availability and reads.
 *
 * @typedef {{ hasData(port: string): boolean, getData(port: string): any }} ProcessInput
 */

/**
 * @param {{ fs?: import("../../lib/fs-port.js").FsPort }} [env]
 * @returns {Component}
 */
export function createComponent(env = {}) {
  /** @type {import("../../lib/fs-port.js").FsPort} */
  const fs = env.fs ?? new NodeFs();

  class Watch extends Component {
    constructor() {
      super({
        description:
          "Drains a spool route into decoded records (side effects: reads and deletes spool files)",
        icon: "inbox",
        inPorts: {
          port: {
            datatype: "string",
            control: true,
            description: "Spool route name (latched)",
          },
          side: {
            datatype: "string",
            control: true,
            description: "Spool half: 'out' (default) or 'in' (latched)",
          },
          schema: {
            datatype: "string",
            control: true,
            description: "Expected schema header (latched; empty accepts any)",
          },
          poll: { datatype: "bang", description: "Drain one pending file" },
        },
        outPorts: {
          record: {
            datatype: "object",
            description: "Decoded record map: seq, headers, and body fields",
          },
          empty: {
            datatype: "boolean",
            description: "True when the route has no pending files",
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
      if (!input.hasData("poll")) return;
      input.getData("poll");
      if (!input.hasData("port")) return output.done();
      const port = input.getData("port");
      if (
        typeof port !== "string" ||
        port === "" ||
        port.split("/").includes("..")
      ) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "mailbox/Watch",
            "port must be a non-empty route name",
          ),
        });
      }
      const side = input.hasData("side") ? input.getData("side") : "out";
      if (side !== "in" && side !== "out") {
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "mailbox/Watch",
            "side must be 'in' or 'out'",
          ),
        });
      }
      const dir = `spool/${side}/${port}`;
      const files = fs.listFiles(dir).filter((name) => name.endsWith(".msg"));
      if (files.length === 0) return output.sendDone({ empty: true });
      const filename = files[0];
      const path = `${dir}/${filename}`;
      const bytes = fs.read(path);
      if (bytes === null) {
        return output.sendDone({
          error: errorEnvelope(
            ERR_PARSE,
            "mailbox/Watch",
            `cannot read ${path}`,
          ),
        });
      }
      const parsed = parseMsgFile(bytes, "mailbox/Watch");
      if (!parsed.ok) {
        // Drop malformed files rather than looping on them; the
        // envelope names the file for triage
        fs.remove(path);
        return output.sendDone({
          error: errorEnvelope(ERR_PARSE, "mailbox/Watch", parsed.reason),
        });
      }
      const schema = input.hasData("schema") ? input.getData("schema") : "";
      if (schema !== "" && parsed.value.headers.schema !== schema) {
        // Drained and rejected: the file is removed so a wrong-schema
        // job cannot loop the route
        fs.remove(path);
        return output.sendDone({
          error: errorEnvelope(
            ERR_BAD_INPUT,
            "mailbox/Watch",
            `schema mismatch: ${parsed.value.headers.schema ?? "none"}`,
          ),
        });
      }
      const record = {
        seq: filename.replace(/\.msg$/, ""),
        ...parsed.value.headers,
        ...parsed.value.body,
      };
      fs.remove(path);
      output.sendDone({ record });
    }
  }

  return new Watch();
}

/**
 * @returns {Component}
 */
export function getComponent() {
  return createComponent();
}
