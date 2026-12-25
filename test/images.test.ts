import assert from "node:assert/strict";
import { test, type TestContext } from "vitest";
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	link,
	truncate,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { image } from "../src/modules/preview/images.ts";

async function fixture(context: TestContext) {
	const cwd = await realpath(await mkdtemp(join(tmpdir(), "grove-image-")));
	context.onTestFinished(() => rm(cwd, { recursive: true, force: true }));
	await mkdir(join(cwd, "assets"));
	return cwd;
}
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
	"base64",
);
test("image preserves PNG bytes and maps known signatures to fixed MIME types", async (context) => {
	const cwd = await fixture(context);
	const headers: [string, string, Buffer][] = [
		["png", "png", png],
		["JPG", "jpeg", Buffer.from("ffd8ffe0", "hex")],
		["jpeg", "jpeg", Buffer.from("ffd8ffe0", "hex")],
		["gif", "gif", Buffer.from("GIF89a")],
		["webp", "webp", Buffer.from("RIFF....WEBPVP8L")],
		[
			"ico",
			"x-icon",
			Buffer.concat([Buffer.from("000001000100", "hex"), Buffer.alloc(16)]),
		],
	];
	for (const [extension, type, data] of headers) {
		const path = `assets/写真.${extension}`;
		await writeFile(join(cwd, path), data);
		assert.equal(
			await image(cwd, path),
			`data:image/${type};base64,${data.toString("base64")}`,
		);
	}
});
test("image rejects unsafe paths, oversize files, SVG and type mismatches", async (context) => {
	const cwd = await fixture(context);
	const file = join(cwd, "photo.png");
	await writeFile(file, png);
	await mkdir(join(cwd, ".git"));
	await writeFile(join(cwd, ".git", "photo.png"), png);
	await writeFile(join(cwd, "photo.gif"), png);
	await writeFile(join(cwd, "photo.svg"), "<svg/>");
	await writeFile(join(cwd, "fake.jpg"), "<svg/>");
	for (const name of [
		file,
		"assets/../photo.png",
		".git/photo.png",
		"photo.gif",
		"photo.svg",
		"fake.jpg",
	])
		await assert.rejects(image(cwd, name));
	await truncate(file, 8 * 1024 * 1024 + 1);
	await assert.rejects(image(cwd, "photo.png"), /8 MiB/);
});
test(
	"image rejects linked files and directories",
	{
		skip: process.platform === "win32",
	},
	async (context) => {
		const cwd = await fixture(context);
		const path = join(cwd, "assets", "photo.png");
		await writeFile(path, png);
		await symlink("assets/photo.png", join(cwd, "photo.png"));
		await symlink("assets", join(cwd, "alias"));
		await assert.rejects(image(cwd, "photo.png"));
		await assert.rejects(image(cwd, "alias/photo.png"));
		await link(path, join(cwd, "copy.png"));
		await assert.rejects(image(cwd, "copy.png"));
	},
);
