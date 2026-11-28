import { describe, expect, it } from "vitest";
import { FORCES_EXTENSIONS, SECTION_EXTENSIONS, SECTION_LABEL, isForcesFile, isSectionFile } from "./files";

describe("section files", () => {
  it("accepts CSiCOL .CDB and PlacaIA .json sections, in any case and from any folder", () => {
    for (const p of [String.raw`C:\obra\P1A.CDB`, "/obra/p1a.cdb", String.raw`D:\x\P1.json`, "/x/P1.JSON"]) expect(isSectionFile(p)).toBe(true);
  });

  it("refuses anything else, including names that merely contain the extension", () => {
    for (const p of ["notas.txt", "P1A.CDB.bak", "json", "fuerzas.xlsx", ""]) expect(isSectionFile(p)).toBe(false);
  });

  it("lists the extensions for the file dialog and names both kinds of section in the label", () => {
    expect(SECTION_EXTENSIONS).toEqual(expect.arrayContaining(["CDB", "cdb", "json"]));
    expect(SECTION_LABEL).toBe("Sección CSiCOL (.CDB) o sección PlacaIA desde ETABS (.json)");
  });

  it("keeps validating the ETABS force tables", () => {
    expect(FORCES_EXTENSIONS).toEqual(["xlsx", "xls", "csv"]);
    for (const p of ["a.xlsx", "a.XLS", "forces.csv"]) expect(isForcesFile(p)).toBe(true);
    for (const p of ["a.json", "a.CDB", "a"]) expect(isForcesFile(p)).toBe(false);
  });
});
