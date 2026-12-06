import assert from "node:assert/strict";
import test from "node:test";
import { commandMayGrowDisk } from "./disk-growth.js";

/** Команды, которые добавляют байты: на заполненном диске их нельзя начинать. */
const GROWTH_COMMANDS = [
  "npm install",
  "npm ci",
  "npm i",
  "npm add react",
  "npm update",
  "npm exec vite",
  "npm run build",
  "pnpm install",
  "pnpm add react",
  "pnpm dlx create-vite",
  "pnpm run build",
  "yarn",
  "yarn install",
  "yarn add react",
  "yarn build",
  "bun install",
  "bun add react",
  "bun run build",
  "npx tsc",
  "pip install -r requirements.txt",
  "pip3 install fastapi",
  "python -m pip install requests",
  "python3 -m venv .venv",
  "python setup.py install",
  "poetry add fastapi",
  "uv sync",
  "cargo build",
  "go build ./...",
  "go mod download",
  "dotnet publish",
  "tsc -p .",
  "vite build",
  "next build",
  "webpack --mode production",
  "esbuild src/index.ts --outfile=dist/index.js",
  "make",
  "cmake --build build",
  "mvn clean package",
  "gradle build",
  "git pull",
  "git fetch origin",
  "git clone https://example.com/repo.git",
  "git lfs pull",
  "curl -o file.zip https://example.com/file.zip",
  "curl -O https://example.com/file.tar.gz",
  "wget https://example.com/file.tar.gz",
  "tar -xzf archive.tar.gz",
  "tar -cf backup.tar src",
  "unzip archive.zip",
  "gunzip archive.gz",
  "cp -r src dist",
  "rsync -a src/ backup/",
  "dd if=/dev/zero of=big.bin bs=1M count=10",
  "fallocate -l 1G big.bin",
  "truncate -s 10M big.bin",
];

/** Составные команды и обёртки: рост прячется не в первом слове. */
const WRAPPED_GROWTH_COMMANDS = [
  "rm -rf node_modules && npm ci",
  "cd app; npm install",
  "npm install & wait",
  "sudo -u app npm ci",
  "env CI=1 npm install",
  "bash -c 'npm install'",
  'sh -lc "npm ci"',
  "find . -name package.json -exec npm install \\;",
  "xargs npm install",
  "(npm install)",
];

/** Уборка, чтение и служебные команды: они должны работать и на полном диске. */
const SAFE_COMMANDS = [
  "",
  "rm -rf node_modules",
  "rm -rf dist .cache coverage",
  "find . -name '*.log' -delete",
  "mv node_modules /tmp/old-node_modules",
  "truncate -s 0 app.log",
  "ls -la",
  "cat package.json",
  "du -sh .",
  "df -h .",
  'grep -r "npm install" src',
  'rg "npm ci" README.md',
  'echo "npm install"',
  "sed -i 's/a/b/' src/app.ts",
  "git status",
  "git log --oneline -5",
  "git checkout main",
  'git commit -m "npm install fix"',
  "npm ls",
  "npm test",
  "npm run dev",
  "npm run lint",
  "yarn test",
  'node -e "console.log(1)"',
  "python -m http.server 3000",
  "curl https://example.com",
  "wget --spider https://example.com/file",
  "tar -tf archive.tar",
  "unzip -l archive.zip",
  "make clean",
  "mvn clean",
  "tsc --noEmit",
  "tsc --version",
  "make --version",
  "npm --version",
  "find . -type f -name '*.ts' | wc -l",
];

test("установка, сборка и скачивание в терминале считаются ростом диска", () => {
  for (const command of GROWTH_COMMANDS) {
    assert.equal(commandMayGrowDisk(command), true, command);
  }
});

test("рост находится в составной команде и за обёрткой", () => {
  for (const command of WRAPPED_GROWTH_COMMANDS) {
    assert.equal(commandMayGrowDisk(command), true, command);
  }
});

test("уборка, чтение и служебные команды не блокируются", () => {
  for (const command of SAFE_COMMANDS) {
    assert.equal(commandMayGrowDisk(command), false, command);
  }
});
