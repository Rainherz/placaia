// Input files the app accepts. Only the extension is checked here; the Rust backend reads and validates the content.

export const SECTION_LABEL = "Sección CSiCOL (.CDB) o sección PlacaIA desde ETABS (.json)";
export const FORCES_LABEL = "Fuerzas de pier de ETABS";

export const SECTION_EXTENSIONS = ["CDB", "cdb", "json"];
export const FORCES_EXTENSIONS = ["xlsx", "xls", "csv"];

const extensionOf = (path: string) => {
  const name = path.split(/[\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

export const isSectionFile = (path: string) => ["cdb", "json"].includes(extensionOf(path));
export const isForcesFile = (path: string) => FORCES_EXTENSIONS.includes(extensionOf(path));

/** A PlacaIA section (.json) may carry its own pier forces, so it can be opened without a forces table. */
export const isPlacaiaSection = (path: string) => extensionOf(path) === "json";
