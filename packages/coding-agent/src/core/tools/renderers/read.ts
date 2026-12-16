/** Re-export; the implementation lives in `@earendil-works/pi-tui-client/tools/renderers/read` so the attached client can render with it too. */
import { setReadmePath } from "@earendil-works/pi-tui-client/tools/readme-path";
import { getReadmePath } from "../../../config.ts";

setReadmePath(getReadmePath());

export * from "@earendil-works/pi-tui-client/tools/renderers/read";
