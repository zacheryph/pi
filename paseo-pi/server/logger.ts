/**
 * The logging the provider needs, in place of the daemon's pino logger. Paseo
 * keeps a plugin's console output (`paseo plugin logs <id>`), so the default
 * logger writes information, warnings and errors there, and debug lines too
 * when the daemon runs with `PERSONAL_PI_DEBUG=1`.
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

/** The variable that turns on debug lines; the plugin process inherits the daemon's environment. */
export const DEBUG_ENV = "PERSONAL_PI_DEBUG";

/** Writes information, warnings and errors to the console, prefixed with `name`. */
export function consoleLogger(
  name: string,
  env: Record<string, string | undefined> = process.env,
): Logger {
  const write = (level: "log" | "warn" | "error") => (context: object, message?: string) =>
    console[level](`[${name}] ${message ?? ""}`, context);
  return {
    debug: env[DEBUG_ENV] === "1" ? write("log") : ignore,
    info: write("log"),
    warn: write("warn"),
    error: write("error"),
  };
}
