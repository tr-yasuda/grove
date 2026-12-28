import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { create } from "tar";

export const springMetadata = {
  groupId: { default: "com.example" },
  artifactId: { default: "demo" },
  bootVersion: {
    default: "4.2.1",
    values: [{ id: "4.2.1", name: "4.2.1" }],
  },
  javaVersion: {
    default: "21",
    values: [
      { id: "21", name: "21" },
      { id: "17", name: "17" },
    ],
  },
  dependencies: {
    values: [
      {
        name: "Web",
        values: [
          {
            id: "web",
            name: "Spring Web",
            description: "Build web applications.",
          },
        ],
      },
    ],
  },
};

export const samplePom = "<project><artifactId>demo</artifactId></project>\n";

export async function springArchive(folder: string) {
  const root = join(folder, "initializr-response");
  const source = "src/main/java/com/example/demo/DemoApplication.java";
  await mkdir(join(root, "src/main/java/com/example/demo"), {
    recursive: true,
  });
  await writeFile(join(root, "pom.xml"), samplePom);
  await writeFile(join(root, "mvnw"), "#!/bin/sh\ntouch must-not-run\n");
  await writeFile(join(root, source), "package com.example.demo;\n");
  return new Response(
    create({ cwd: root, gzip: true }, ["pom.xml", "mvnw", "src"]),
  );
}
