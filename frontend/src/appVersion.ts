// The version of the app, shown in the "À propos" window (#363). A release build gets it from the
// git tag (`PSICE_VERSION`, set by build.ps1 and the release workflow); any other build carries
// the version of package.json with "-dev", so it is not taken for a release.

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The version of a build: `raw` (a tag "v1.2.3" or a version "1.2.3") when it is a SemVer
 * version, else `fallback` with "-dev".
 */
export function resolveVersion(raw: string | undefined, fallback: string): string {
  const version = (raw ?? "").trim().replace(/^v/, "");
  return SEMVER.test(version) ? version : `${fallback.replace(/-dev$/, "")}-dev`;
}
