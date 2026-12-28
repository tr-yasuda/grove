import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testGitIdentity } from "./gitIdentity.ts";

export const vueFile = "Page.vue";
export const componentFile = "PriceCard.vue";
export const deliveryFile = "Delivery.ts";

export const pageVue = `<script setup lang="ts">
import PriceCard from "./PriceCard.vue";
</script>

<template>
  <price-card display-title="Lunch">
    <template #actions>Order</template>
  </price-card>
</template>

<script lang="ts">
import type { Delivery } from "./Delivery";
export function send(driver: Delivery) {
  return driver.deliver();
}
</script>
`;

const priceCard = `<script setup lang="ts">
defineProps<{ displayTitle: string; itemCount?: number }>();
defineSlots<{ actions: () => unknown }>();
</script>

<template>
  <h2>{{ displayTitle }}</h2>
  <slot name="actions" />
</template>
`;

export async function vueProject(repo: string) {
  await Promise.all([
    writeFile(join(repo, ".gitignore"), "node_modules\n"),
    writeFile(join(repo, vueFile), pageVue),
    writeFile(join(repo, componentFile), priceCard),
    writeFile(
      join(repo, deliveryFile),
      `export interface Delivery {
  deliver(): string;
}
export class Bike implements Delivery {
  deliver() { return "bike"; }
}
export class Van implements Delivery {
  deliver() { return "van"; }
}
`,
    ),
    writeFile(
      join(repo, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          target: "ESNext",
        },
        include: ["*.vue"],
      }),
    ),
  ]);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Vue SFC");
}

export function vueConfiguration(nodeModules: string) {
  return {
    executable: join(nodeModules, ".bin/vue-language-server"),
    args: ["--stdio"],
    language: "vue",
    suffix: ".vue",
    vueTypeScript: {
      executable: join(nodeModules, ".bin/typescript-language-server"),
      args: ["--stdio"],
      pluginLocation: join(nodeModules, "@vue/language-server"),
      tsserver: join(nodeModules, "typescript/lib/tsserver.js"),
    },
  };
}
