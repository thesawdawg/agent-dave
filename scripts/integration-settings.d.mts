/** The dashboard reads only the flags and identifiers it needs from each personal file. */
type JsonObject = Record<string, unknown>;
export function readJson(file: string): Promise<JsonObject>;
export function saveJson(file: string, value: JsonObject): Promise<void>;
export function githubServer(url: string): JsonObject;
export function ownsRedmine(old: JsonObject, entry: unknown): boolean;
export function redmineCandidates(servers: JsonObject): string[];
