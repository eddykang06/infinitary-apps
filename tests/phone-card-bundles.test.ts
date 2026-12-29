import { describe, expect, it } from "vitest";
import { phoneFile } from "./helpers/phoneFiles";

/**
 * The phone apps' card and panel hosts, and the catalog file each page loads before them, are bundled for a web view
 * whose page defines no Node globals, so a bundle that reads `process.env` stops with a ReferenceError before its host
 * starts and no card or panel opens. The bundles are the files `scripts/generate-phone-cards.ts` writes.
 */
const BUNDLES = [
  "ios/Infinitary/InfinitaryApp/CardAssets/CardCatalog.generated.js",
  "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js",
  "ios/Infinitary/InfinitaryApp/CardAssets/PanelHost.generated.js",
  "android/app/src/main/assets/cards/CardCatalog.generated.js",
  "android/app/src/main/assets/cards/CardHost.generated.js",
  "android/app/src/main/assets/cards/PanelHost.generated.js",
];

describe("the phone card bundles", () => {
  it.each(BUNDLES)("never read process.env: %s", (path) => {
    expect(phoneFile(path)).not.toMatch(/\bprocess\.env\b/);
  });
});
