import type { IncomingMessage, ServerResponse } from "node:http";
import { handleGenerate } from "../src/server/handler.js";

export default function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handleGenerate(req, res);
}
