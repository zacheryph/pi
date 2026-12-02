/**
 * The logging the provider needs, in place of the daemon's pino logger. Paseo
 * keeps a plugin's console output (`paseo plugin logs <id>`), so the default
 * logger writes warnings and errors there and drops the rest.
 */
export interface Logger {
  debug(context: object, message?: string): void;
  info(context: object, message?: string): void;
  warn(context: object, message?: string): void;
  error(context: object, message?: string): void;
}

const ignore = () => {};

/** A logger that drops everything, for tests. */
export const silentLogger: Logger = { debug: ignore, info: ignore, warn: ignore, error: ignore };

/** Writes information, warnings and errors to the console, prefixed with `name`. */
export function consoleLogger(name: string): Logger {
  const write = (level: "log" | "warn" | "error") => (context: object, message?: string) =>
    console[level](`[${name}] ${message ?? ""}`, context);
  return { debug: ignore, info: write("log"), warn: write("warn"), error: write("error") };
}
