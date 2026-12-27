export const REDIS_DATA_DIR = "db/redis";
export const MIGRATION_MARKER = ".wocker-migration";

// The marker stays in the new directory until everything is moved, so an interrupted run can be repeated.
export const MIGRATION_SCRIPT = [
    "set -e",
    `touch /new/${MIGRATION_MARKER}`,
    "cp -a /old/. /new/",
    "find /old -mindepth 1 -delete",
    `rm -f /new/${MIGRATION_MARKER}`
].join("\n");
