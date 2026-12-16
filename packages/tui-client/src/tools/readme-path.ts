/**
 * Where the coding-agent package's README lives, as the read renderer's docs classification needs it.
 * The launcher sets it from its own config; a process that never sets it classifies no docs files.
 */
let readmePath: string | undefined;

/** Sets the package README path the read renderer classifies files against. */
export function setReadmePath(path: string | undefined): void {
	readmePath = path;
}

/** The package README path, or undefined when the launcher set none. */
export function getReadmePath(): string | undefined {
	return readmePath;
}
