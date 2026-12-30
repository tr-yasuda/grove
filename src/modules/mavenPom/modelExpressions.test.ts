import { expect, test } from "vitest";
import {
  isMavenModelExpression,
  mavenModelGetterPath,
} from "./modelExpressions.ts";

test.each([
  "project.version",
  "project.Version",
  "pom.Build.Directory",
  "project.Build.directory",
  "project.build.Directory",
  "project.Organization.Name",
  "project.ıd",
  "project.ſcm.Url",
  "basedir",
  "project.basedir",
  "pom.baseUri",
  "maven.build.timestamp",
])("%s を Maven のモデル式に照合する", (name) => {
  expect(isMavenModelExpression(name)).toBe(true);
});

test.each([
  "Project.version",
  "POM.build.directory",
  "project.VERSION",
  "pom.Build.DIRECTORY",
  "project.SCM.url",
  "project.Build.SourceEncoding",
  "project.build.sourceEncoding",
  "project.Basedir",
  "pom.BaseUri",
  "baseUri",
  "Basedir",
  "version",
  "Build.Directory",
  "maven.build.Timestamp",
])("%s をプロパティ名として検索できる", (name) => {
  expect(isMavenModelExpression(name)).toBe(false);
});

test.each([
  ["project.Organization.Name", "organization.name"],
  ["pom.organization.Url", "organization.url"],
  ["organization.name", undefined],
])("%s から組織の getter のパスを確認できる", (name, path) => {
  expect(mavenModelGetterPath(name)).toBe(path);
});
