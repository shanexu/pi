import { afterEach, expect, it, vi } from "vitest";
import { defaultSocketPath } from "../src/socket-path.ts";

afterEach(() => {
	vi.unstubAllEnvs();
});

it("uses the runtime dir when XDG_RUNTIME_DIR is set", () => {
	vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000");
	expect(defaultSocketPath("abc", "/home/u/.pi/agent")).toBe("/run/user/1000/pi/abc.sock");
});

it("falls back to the agent dir when the runtime dir is absent", () => {
	vi.stubEnv("XDG_RUNTIME_DIR", "");
	expect(defaultSocketPath("abc", "/home/u/.pi/agent")).toBe("/home/u/.pi/agent/run/abc.sock");
});

it("refuses a session id that could escape the directory", () => {
	expect(() => defaultSocketPath("../../etc/x", "/tmp/a")).toThrow(/session id/);
});
