import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { NpmLinkCommand } from "../../../src/cli/commands/npm-link.command";
import {
  makeScratchDir,
  runCommand,
  writeGitModules,
  writePackageJson,
} from "./test-support";

// unlink/passthrough operations shell out to npm; block the real exec so the
// suite can never run npm against the machine
jest.mock("node:child_process", () => ({
  execSync: jest.fn(),
}));

// with the mock factory in place the imported execSync is the jest mock
const execSyncMock = execSync as unknown as jest.Mock;

function linkWorkspace(): string {
  const dir = makeScratchDir("npm-link-");
  writeGitModules(dir, ["core", "styles", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });

  // core exposes lib/, styles exposes dist/
  writePackageJson(path.join(dir, "core"), {
    name: "@decaf-ts/core",
    version: "1.0.0",
  });
  fs.mkdirSync(path.join(dir, "core", "lib"), { recursive: true });
  writePackageJson(path.join(dir, "styles"), {
    name: "@decaf-ts/styles",
    version: "1.0.0",
  });
  fs.mkdirSync(path.join(dir, "styles", "dist"), { recursive: true });

  // app consumes core and styles
  writePackageJson(path.join(dir, "app"), {
    name: "@decaf-ts/app",
    version: "1.0.0",
    dependencies: {
      "@decaf-ts/core": "^1.0.0",
      "@decaf-ts/styles": "^1.0.0",
    },
  });
  fs.mkdirSync(path.join(dir, "app", "node_modules", "@decaf-ts"), {
    recursive: true,
  });
  fs.mkdirSync(
    path.join(dir, "app", "node_modules", "@decaf-ts", "core", "lib"),
    { recursive: true }
  );

  return dir;
}

function runIn(dir: string, answers: Record<string, unknown>) {
  const originalCwd = process.cwd();
  process.chdir(dir);
  const cmd = new NpmLinkCommand();
  return runCommand(cmd, answers).finally(() => process.chdir(originalCwd));
}

type ModuleSpec = {
  name: string;
  lib?: "lib" | "dist";
  dependencies?: Record<string, string>;
  installed?: string[];
};

function addModule(dir: string, module: string, spec: ModuleSpec): void {
  writePackageJson(path.join(dir, module), {
    name: spec.name,
    version: "1.0.0",
    ...(spec.dependencies ? { dependencies: spec.dependencies } : {}),
  });
  fs.mkdirSync(path.join(dir, module, spec.lib ?? "lib"), {
    recursive: true,
  });
  for (const dep of spec.installed ?? []) {
    const depLib = path.join(
      dir,
      module,
      "node_modules",
      dep,
      dep.endsWith("styles") ? "dist" : "lib"
    );
    fs.mkdirSync(depLib, { recursive: true });
    fs.writeFileSync(path.join(depLib, ".installed"), "installed", "utf-8");
  }
}

function isolationWorkspace(): string {
  const dir = makeScratchDir("npm-link-isolation-");
  writeGitModules(dir, ["core", "decoration", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "core", { name: "@decaf-ts/core" });
  addModule(dir, "decoration", { name: "@decaf-ts/decoration" });
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: {
      "@decaf-ts/core": "^1.0.0",
      "@decaf-ts/decoration": "^1.0.0",
    },
    installed: ["@decaf-ts/core", "@decaf-ts/decoration"],
  });
  return dir;
}

function hubWorkspace(): string {
  const dir = makeScratchDir("npm-link-hub-");
  writeGitModules(dir, ["core", "for-typeorm", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "core", { name: "@decaf-ts/core" });
  addModule(dir, "for-typeorm", {
    name: "@decaf-ts/for-typeorm",
    dependencies: { "@decaf-ts/core": "^1.0.0" },
    installed: ["@decaf-ts/core"],
  });
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: { "@decaf-ts/core": "^1.0.0" },
    installed: ["@decaf-ts/core"],
  });
  return dir;
}

function nonLibHubWorkspace(): string {
  const dir = makeScratchDir("npm-link-hub-nonlib-");
  writeGitModules(dir, ["core", "for-nest", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "core", { name: "@decaf-ts/core" });
  addModule(dir, "for-nest", {
    name: "@decaf-ts/for-nest",
    dependencies: {
      "@decaf-ts/core": "^1.0.0",
      "@nestjs/core": "^12.4.0",
    },
    installed: ["@decaf-ts/core"],
  });
  // installed packages without a lib/ build output, like every @nestjs/* package
  const hubNest = path.join(
    dir,
    "for-nest",
    "node_modules",
    "@nestjs",
    "core"
  );
  fs.mkdirSync(hubNest, { recursive: true });
  fs.writeFileSync(path.join(hubNest, "index.js"), "hub", "utf-8");
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: {
      "@decaf-ts/core": "^1.0.0",
      "@nestjs/core": "^12.5.1",
    },
    installed: ["@decaf-ts/core"],
  });
  const appNest = path.join(dir, "app", "node_modules", "@nestjs", "core");
  fs.mkdirSync(appNest, { recursive: true });
  fs.writeFileSync(path.join(appNest, "index.js"), "app", "utf-8");
  return dir;
}

function traversalWorkspace(): {
  dir: string;
  victim: string;
  victimLib: string;
} {
  const dir = makeScratchDir("npm-link-traversal-");
  writeGitModules(dir, ["for-nest", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "for-nest", { name: "@decaf-ts/for-nest" });
  // an installed package outside the consuming module that a hostile
  // dependency name would reach through "..". The sentinel lives inside the
  // resolved link/delete target (<victim>/lib) so the vulnerable pre-fix code
  // actually reaches it: the link path deletes and re-symlinks it, the unlink
  // path rm -rf's the whole package directory.
  const victim = path.join(dir, "victim", "node_modules", "precious");
  const victimLib = path.join(victim, "lib");
  fs.mkdirSync(victimLib, { recursive: true });
  fs.writeFileSync(
    path.join(victimLib, "irreplaceable.txt"),
    "keep",
    "utf-8"
  );
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: {
      "@decaf-ts/../../../victim/node_modules/precious": "^1.0.0",
    },
  });
  return { dir, victim, victimLib };
}

function missingScopeWorkspace(): { dir: string; appNest: string } {
  const dir = makeScratchDir("npm-link-missing-scope-");
  writeGitModules(dir, ["for-nest", "app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "for-nest", {
    name: "@decaf-ts/for-nest",
    dependencies: { "@nestjs/core": "^12.4.0" },
  });
  const hubNest = path.join(
    dir,
    "for-nest",
    "node_modules",
    "@nestjs",
    "core"
  );
  fs.mkdirSync(hubNest, { recursive: true });
  fs.writeFileSync(path.join(hubNest, "index.js"), "hub", "utf-8");
  // app declares the dependency but has no node_modules/@nestjs directory yet
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: { "@nestjs/core": "^12.5.1" },
  });
  return {
    dir,
    appNest: path.join(dir, "app", "node_modules", "@nestjs", "core"),
  };
}

function decafSourceWorkspace(): { dir: string; src: string } {
  const dir = makeScratchDir("npm-link-src-");
  writeGitModules(dir, ["app"]);
  writePackageJson(dir, { name: "@decaf-ts/fake-root", version: "1.0.0" });
  addModule(dir, "app", {
    name: "@decaf-ts/app",
    dependencies: { "@decaf-ts/core": "^1.0.0" },
    installed: ["@decaf-ts/core"],
  });
  const src = makeScratchDir("npm-link-srcroot-");
  writePackageJson(path.join(src, "core"), {
    name: "@decaf-ts/core",
    version: "1.0.0",
  });
  fs.mkdirSync(path.join(src, "core", "lib"), { recursive: true });
  return { dir, src };
}

function symlinkTarget(target: string): boolean {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function withExitSpy<T>(fn: (exitSpy: jest.SpyInstance) => Promise<T>): Promise<T> {
  const exitSpy = jest
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);
  return fn(exitSpy).finally(() => exitSpy.mockRestore());
}

describe("NpmLinkCommand", () => {
  it("links scoped dependencies to their local module outputs (lib for regular packages, dist for styles)", async () => {
    const dir = linkWorkspace();

    await runIn(dir, { operation: "link", excludes: [] });

    const coreLink = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );
    expect(fs.realpathSync(coreLink)).toBe(path.resolve(dir, "core", "lib"));

    const stylesLink = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "styles",
      "dist"
    );
    expect(fs.realpathSync(stylesLink)).toBe(
      path.resolve(dir, "styles", "dist")
    );
  });

  it("skips dependencies that match the exclusion patterns", async () => {
    const dir = linkWorkspace();
    // styles ships a real installed folder that must survive untouched
    const stylesDist = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "styles",
      "dist"
    );
    fs.mkdirSync(stylesDist, { recursive: true });
    fs.writeFileSync(path.join(stylesDist, "installed.css"), "installed", "utf-8");

    await runIn(dir, {
      operation: "link",
      excludes: ["@decaf-ts/styles"],
    });

    // styles was excluded: the installed folder was not replaced by a symlink
    expect(fs.lstatSync(stylesDist).isSymbolicLink()).toBe(false);
    expect(
      fs.readFileSync(path.join(stylesDist, "installed.css"), "utf-8")
    ).toBe("installed");
    // core was still linked
    expect(
      fs
        .lstatSync(
          path.join(dir, "app", "node_modules", "@decaf-ts", "core", "lib")
        )
        .isSymbolicLink()
    ).toBe(true);
  });

  it("skips dependencies whose local source output does not exist", async () => {
    const dir = linkWorkspace();
    fs.rmSync(path.join(dir, "core", "lib"), { recursive: true });

    await runIn(dir, { operation: "link", excludes: [] });

    // the stale installed directory is left untouched
    expect(
      fs
        .lstatSync(
          path.join(dir, "app", "node_modules", "@decaf-ts", "core", "lib")
        )
        .isSymbolicLink()
    ).toBe(false);
  });

  it("skips self-references where the consuming module owns the source", async () => {
    const dir = linkWorkspace();
    // core now depends on itself
    writePackageJson(path.join(dir, "core"), {
      name: "@decaf-ts/core",
      version: "1.0.0",
      dependencies: { "@decaf-ts/core": "^1.0.0" },
    });

    await runIn(dir, { operation: "link", excludes: [] });

    expect(
      fs.existsSync(path.join(dir, "core", "node_modules"))
    ).toBe(false);
  });

  it("limits processing to modules matching --include patterns", async () => {
    const dir = linkWorkspace();
    writePackageJson(path.join(dir, "styles"), {
      name: "@decaf-ts/styles",
      version: "1.0.0",
      dependencies: { "@decaf-ts/core": "^1.0.0" },
    });

    await runIn(dir, {
      operation: "link",
      excludes: [],
      include: ["app"],
    });

    // app was processed
    expect(
      fs
        .lstatSync(
          path.join(dir, "app", "node_modules", "@decaf-ts", "core", "lib")
        )
        .isSymbolicLink()
    ).toBe(true);
    // styles was filtered out
    expect(
      fs.existsSync(path.join(dir, "styles", "node_modules"))
    ).toBe(false);
  });

  it("exits when --packages is given without --mainPackagePath", async () => {
    const dir = linkWorkspace();
    const exitSpy = jest
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);

    try {
      await runIn(dir, {
        operation: "link",
        excludes: [],
        packages: ["some-package"],
        mainPackagePath: "",
      });

      expect(exitSpy).toHaveBeenCalledWith(1);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it("unlink removes the links and reinstalls via npm run do-install", async () => {
    const dir = linkWorkspace();
    await runIn(dir, { operation: "link", excludes: [] });

    execSyncMock.mockClear();

    await runIn(dir, { operation: "unlink", excludes: [] });

    expect(
      fs.existsSync(path.join(dir, "app", "node_modules", "@decaf-ts", "core"))
    ).toBe(false);
    expect(execSyncMock).toHaveBeenCalledWith(
      "npm run do-install",
      expect.objectContaining({ cwd: path.join(dir, "app") })
    );
  });

  it("passes any other operation through to npm in each module", async () => {
    const dir = linkWorkspace();
    execSyncMock.mockClear();

    await runIn(dir, { operation: "install", excludes: [] });

    const calls = execSyncMock.mock.calls as unknown as [string, ...unknown[]][];
    const installCalls = calls.filter((c) => c[0] === "npm install");
    expect(installCalls.length).toBeGreaterThan(0);
    expect(
      installCalls.every(
        (c) => path.resolve((c[1] as { cwd: string }).cwd).startsWith(dir)
      )
    ).toBe(true);
  });
});

describe("NpmLinkCommand module isolation", () => {
  it("isolation leaves non-selected sources installed", async () => {
    const dir = isolationWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      onlyModules: ["core"],
    });

    const appCore = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );
    const appDecoration = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "decoration",
      "lib"
    );

    // app was not selected, so its installed copies survive untouched
    expect(symlinkTarget(appCore)).toBe(false);
    expect(symlinkTarget(appDecoration)).toBe(false);
    expect(fs.existsSync(path.join(appCore, ".installed"))).toBe(true);
    expect(fs.existsSync(path.join(appDecoration, ".installed"))).toBe(true);
  });

  it("isolation still links selected sources", async () => {
    const dir = isolationWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      onlyModules: ["core", "app"],
    });

    const appCore = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );
    const appDecoration = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "decoration",
      "lib"
    );

    expect(fs.realpathSync(appCore)).toBe(path.resolve(dir, "core", "lib"));
    // decoration is not selected: its installed copy is left in place
    expect(symlinkTarget(appDecoration)).toBe(false);
    expect(fs.existsSync(path.join(appDecoration, ".installed"))).toBe(true);
  });

  it("unlink respects isolation", async () => {
    const dir = isolationWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      onlyModules: ["core", "app"],
    });
    execSyncMock.mockClear();

    await runIn(dir, {
      operation: "unlink",
      excludes: [],
      onlyModules: ["core", "app"],
    });

    // the isolated link is removed
    expect(
      fs.existsSync(path.join(dir, "app", "node_modules", "@decaf-ts", "core"))
    ).toBe(false);
    // the non-isolated installed copy is left untouched
    const appDecoration = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "decoration",
      "lib"
    );
    expect(fs.existsSync(path.join(appDecoration, ".installed"))).toBe(true);
    // unlink still reinstalls the selected modules
    expect(execSyncMock).toHaveBeenCalledWith(
      "npm run do-install",
      expect.objectContaining({ cwd: path.join(dir, "app") })
    );
  });
});

describe("NpmLinkCommand hub centering", () => {
  it("centers linked dependencies through the hub module", async () => {
    const dir = hubWorkspace();

    await runIn(dir, { operation: "link", excludes: [], hub: "for-typeorm" });

    const hubCore = path.join(
      dir,
      "for-typeorm",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );
    const appCore = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );

    expect(fs.realpathSync(hubCore)).toBe(path.resolve(dir, "core", "lib"));
    // app resolves through the hub's copy, which itself points at the source
    expect(fs.realpathSync(appCore)).toBe(path.resolve(dir, "core", "lib"));
  });

  it("processes the hub even when it is not selected", async () => {
    const dir = hubWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      hub: "for-typeorm",
      onlyModules: ["app"],
    });

    const hubCore = path.join(
      dir,
      "for-typeorm",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );
    const appCore = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );

    expect(fs.realpathSync(hubCore)).toBe(path.resolve(dir, "core", "lib"));
    expect(fs.realpathSync(appCore)).toBe(path.resolve(dir, "core", "lib"));
  });
});

describe("NpmLinkCommand hub centering of non-lib packages", () => {
  it("links an installed package whole when it has no lib output", async () => {
    const dir = nonLibHubWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      hub: "for-nest",
      packages: ["@nestjs/*"],
      mainPackagePath: path.join(
        dir,
        "for-nest",
        "node_modules",
        "@nestjs"
      ),
    });

    const appNest = path.join(
      dir,
      "app",
      "node_modules",
      "@nestjs",
      "core"
    );
    const hubNest = path.join(
      dir,
      "for-nest",
      "node_modules",
      "@nestjs",
      "core"
    );

    // the consumer's stale copy is replaced by a whole-package symlink to the
    // hub's single physical instance
    expect(symlinkTarget(appNest)).toBe(true);
    expect(fs.realpathSync(appNest)).toBe(fs.realpathSync(hubNest));
    expect(fs.readFileSync(path.join(appNest, "index.js"), "utf-8")).toBe(
      "hub"
    );
    // the hub's own installed copy is left as a real directory
    expect(fs.lstatSync(hubNest).isSymbolicLink()).toBe(false);
  });

  it("still links lib outputs for built packages in the same run", async () => {
    const dir = nonLibHubWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      hub: "for-nest",
      packages: ["@nestjs/*"],
      mainPackagePath: path.join(
        dir,
        "for-nest",
        "node_modules",
        "@nestjs"
      ),
    });

    const appCore = path.join(
      dir,
      "app",
      "node_modules",
      "@decaf-ts",
      "core",
      "lib"
    );

    expect(fs.realpathSync(appCore)).toBe(path.resolve(dir, "core", "lib"));
  });

  it("rejects a dependency name that escapes node_modules instead of deleting outside it", async () => {
    const { dir, victim, victimLib } = traversalWorkspace();

    await runIn(dir, {
      operation: "link",
      excludes: [],
      hub: "for-nest",
    });

    // the resolved delete/link target survives as a real directory: the
    // vulnerable pre-fix code deletes <victim>/lib and swaps it for a
    // self-referential symlink (reading it then throws ELOOP)
    expect(fs.lstatSync(victimLib).isSymbolicLink()).toBe(false);
    expect(
      fs.readFileSync(path.join(victimLib, "irreplaceable.txt"), "utf-8")
    ).toBe("keep");
    expect(fs.lstatSync(victim).isSymbolicLink()).toBe(false);
  });

  it("rejects a dependency name that escapes node_modules on unlink instead of deleting outside it", async () => {
    const { dir, victim, victimLib } = traversalWorkspace();

    await runIn(dir, { operation: "unlink", excludes: [] });

    // the vulnerable pre-fix unlink path rm -rf'd the whole resolved package
    // directory; the fixed path leaves it completely intact
    expect(fs.existsSync(victim)).toBe(true);
    expect(fs.lstatSync(victim).isDirectory()).toBe(true);
    expect(
      fs.readFileSync(path.join(victimLib, "irreplaceable.txt"), "utf-8")
    ).toBe("keep");
  });

  it("creates the consumer's scoped node_modules dir when the whole-package target is missing", async () => {
    const { dir, appNest } = missingScopeWorkspace();

    await withExitSpy(async (exitSpy) => {
      await runIn(dir, {
        operation: "link",
        excludes: [],
        hub: "for-nest",
        packages: ["@nestjs/*"],
        mainPackagePath: path.join(
          dir,
          "for-nest",
          "node_modules",
          "@nestjs"
        ),
      });

      expect(exitSpy).not.toHaveBeenCalledWith(1);
      expect(symlinkTarget(appNest)).toBe(true);
      expect(fs.realpathSync(appNest)).toBe(
        fs.realpathSync(
          path.join(dir, "for-nest", "node_modules", "@nestjs", "core")
        )
      );
    });
  });
});

describe("NpmLinkCommand decafSourcePath", () => {
  it("resolves @decaf-ts dependencies to the decaf source checkout", async () => {
    const { dir, src } = decafSourceWorkspace();

    await withExitSpy(async (exitSpy) => {
      await runIn(dir, {
        operation: "link",
        excludes: [],
        packages: ["@decaf-ts/*"],
        mainPackagePath: "",
        decafSourcePath: src,
      });

      const appCore = path.join(
        dir,
        "app",
        "node_modules",
        "@decaf-ts",
        "core",
        "lib"
      );
      expect(fs.realpathSync(appCore)).toBe(
        path.resolve(src, "core", "lib")
      );
      // --decafSourcePath satisfies the --packages requirement on its own
      expect(exitSpy).not.toHaveBeenCalledWith(1);
    });
  });

  it("exits 1 and creates no link when decafSourcePath does not exist", async () => {
    const { dir } = decafSourceWorkspace();

    await withExitSpy(async (exitSpy) => {
      await runIn(dir, {
        operation: "link",
        excludes: [],
        packages: ["@decaf-ts/*"],
        mainPackagePath: "",
        decafSourcePath: "/does/not/exist",
      });

      expect(exitSpy).toHaveBeenCalledWith(1);
      // the installed copy survives and was not replaced by a symlink
      expect(
        symlinkTarget(
          path.join(dir, "app", "node_modules", "@decaf-ts", "core", "lib")
        )
      ).toBe(false);
    });
  });
});
