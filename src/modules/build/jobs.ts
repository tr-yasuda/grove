import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { read } from "../../git.ts";
export type Job = {
	key: string;
	group: string;
	command: string;
	script?: string;
};
type ExecutableJob = Job & { exe: string; args: string[] };

// Only generated argv may leave this module. A renderer cannot supply a shell command.
export async function jobs(cwd: string) {
	const files = new Set(
		(await readdir(cwd, { withFileTypes: true }))
			.filter((f) => f.isFile())
			.map((f) => f.name),
	);
	const discoveredJobs: ExecutableJob[] = [];
	function add(group: string, exe: string, args: string[], script?: string) {
		const key = createHash("sha256")
			.update(JSON.stringify([exe, args, script]))
			.digest("hex");
		discoveredJobs.push({
			key,
			group,
			exe,
			args,
			command: [exe, ...args].join(" "),
			script,
		});
	}
	if (files.has("package.json")) {
		const manager = files.has("pnpm-lock.yaml")
			? "pnpm"
			: files.has("yarn.lock")
				? "yarn"
				: files.has("bun.lock")
					? "bun"
					: "npm";
		const text = await read(cwd, "package.json");
		let scripts: unknown;
		try {
			scripts = JSON.parse(text)?.scripts;
		} catch {
			/* Invalid JSON is diagnosed in the editor. */
		}
		if (scripts && typeof scripts === "object")
			for (const [name, script] of Object.entries(scripts)) {
				if (typeof script === "string" && /^[a-zA-Z0-9_][\w.:/-]*$/.test(name))
					add(manager, manager, ["run", name], script);
			}
	}
	const group = (name: string, bin: string, commands: string[]) => {
		for (const cmd of commands) add(name, bin, cmd.split(" "));
	};
	if (files.has("pom.xml"))
		group("Maven", files.has("mvnw") ? "./mvnw" : "mvn", [
			"compile",
			"test",
			"package",
			"verify",
		]);
	if (
		[
			"build.gradle",
			"build.gradle.kts",
			"settings.gradle",
			"settings.gradle.kts",
		].some((f) => files.has(f))
	)
		group("Gradle", files.has("gradlew") ? "./gradlew" : "gradle", [
			"tasks",
			"build",
			"test",
			"check",
		]);
	if (files.has("build.xml"))
		group("Ant", "ant", ["-projecthelp", "compile", "test"]);
	if (files.has("Cargo.toml"))
		group("Cargo", "cargo", ["check", "test", "clippy", "build"]);
	if (files.has("go.mod"))
		group("Go", "go", ["test ./...", "vet ./...", "build ./..."]);
	if (files.has("tsconfig.json") && files.has("package.json"))
		group("TypeScript", "./node_modules/.bin/tsc", ["--noEmit"]);
	if (files.has("Dockerfile")) group("Docker", "docker", ["build ."]);
	if (
		[
			"docker-compose.yml",
			"docker-compose.yaml",
			"compose.yml",
			"compose.yaml",
		].some((f) => files.has(f))
	)
		group("Docker Compose", "docker", [
			"compose config --quiet",
			"compose build",
			"compose ps",
		]);
	if (files.has("pyproject.toml"))
		group("Python", "python3", ["-m pytest", "-m unittest discover"]);
	if (files.has("Makefile")) group("Make", "make", ["all", "test"]);
	if (files.has("CMakeLists.txt"))
		group("CMake", "cmake", ["-S . -B build", "--build build"]);
	return discoveredJobs;
}
export async function availableJobs(cwd: string): Promise<Job[]> {
	return (await jobs(cwd)).map(({ key, group, command, script }) => ({
		key,
		group,
		command,
		script,
	}));
}
