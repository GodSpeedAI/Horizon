/**
 * `horizon-terminal`: makes this terminal the Horizon terminal of a Horizon that runs as a service.
 * It shows the codes the service sends and passes on what the person types. It opens no store and starts no server.
 */
import { createConnection } from "node:net";

const path = process.argv[2];
if (path === undefined) {
  console.error("horizon-terminal: name the socket of the running Horizon.");
  process.exit(2);
}
// A code must be read by a person, so it is never sent down a pipe or into a file.
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("horizon-terminal: run this in an interactive terminal.");
  process.exit(2);
}
const socket = createConnection(path);
socket.on("connect", () => {
  process.stdin.on("data", (chunk) => socket.write(chunk));
  process.stdin.on("end", () => socket.end());
});
socket.on("data", (chunk) => process.stdout.write(chunk));
socket.on("error", () => {
  console.error("horizon-terminal: Horizon is not running, or this account may not attach to it.");
  process.exit(1);
});
socket.on("close", () => process.exit(0));
