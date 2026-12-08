import type { MessageKey } from "../index";

export const terminal: Partial<Record<MessageKey, string>> = {
  "terminal.title": "Terminal",
  "terminal.workdirTitle": "Working folder for the commands",
  "terminal.clear": "Clear",
  "terminal.clearTitle": "Clear the output",
  "terminal.running": "running…",
  "terminal.commandAria": "Command for the terminal",
  "terminal.commandTitle": "The command runs in the project folder",
  "terminal.runTitle": "Run",
  "terminal.folder": "folder: {path}",
  "terminal.noOutput": "the command finished without output",
  "terminal.noOutputError": "the command failed without output",
};
