import { describe, expect, it } from "vitest";
import { getAutocompleteSourceTag, prefixAutocompleteDescription } from "../src/core/autocomplete-description.ts";
import type { SourceInfo } from "../src/core/source-info.ts";

function sourceInfo(overrides: Partial<SourceInfo>): SourceInfo {
	return {
		path: "/tmp/example",
		source: "local",
		scope: "user",
		origin: "top-level",
		...overrides,
	};
}

describe("autocomplete source tags", () => {
	it("leaves built-in commands untagged", () => {
		expect(getAutocompleteSourceTag(sourceInfo({ source: "builtin" }))).toBeUndefined();
		expect(getAutocompleteSourceTag(undefined)).toBeUndefined();
	});

	it("tags local, npm and git sources with their scope", () => {
		expect(getAutocompleteSourceTag(sourceInfo({ scope: "project", source: "auto" }))).toBe("p");
		expect(getAutocompleteSourceTag(sourceInfo({ scope: "user", source: "npm:@acme/tools" }))).toBe(
			"u:npm:@acme/tools",
		);
		expect(
			getAutocompleteSourceTag(sourceInfo({ scope: "project", source: "https://github.com/acme/tools.git#v1.2.0" })),
		).toBe("p:git:github.com/acme/tools@v1.2.0");
		expect(getAutocompleteSourceTag(sourceInfo({ scope: "temporary", source: "cli" }))).toBe("t");
	});

	it("prefixes descriptions only when there is a tag", () => {
		expect(prefixAutocompleteDescription("Run tests", sourceInfo({ scope: "user", source: "local" }))).toBe(
			"[u] Run tests",
		);
		expect(prefixAutocompleteDescription(undefined, sourceInfo({ scope: "project", source: "local" }))).toBe("[p]");
		expect(prefixAutocompleteDescription("Built in", sourceInfo({ source: "builtin" }))).toBe("Built in");
	});
});
