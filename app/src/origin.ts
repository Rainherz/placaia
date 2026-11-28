import type { SectionSource } from "./types";

/** "Edificio.EDB · pisos N1, N2": the ETABS model and the story group a PlacaIA section stands for. */
export function originText(source: SectionSource): string {
  const stories = source.stories.length > 0 ? source.stories : source.story ? [source.story] : [];
  const parts = [source.etabs_model || "modelo sin nombre"];
  if (stories.length > 0) parts.push(`${stories.length === 1 ? "piso" : "pisos"} ${stories.join(", ")}`);
  return parts.join(" · ");
}
