const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("sky", {
  on: (name, fn) => {
    if (["ui", "mark", "clear"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      [
        "resize",
        "stop",
        "hide",
        "result",
        "audio",
        "command",
        "next",
        "warm",
      ].includes(name)
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "voice",
        "settings",
        "set",
        "connect",
        "models",
        "permissions",
        "testAccess",
        "shortcut",
        "startAtLogin",
        "checkUpdates",
        "openLink",
        "openSetup",
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});

const VOIDX_EVENTS = ["voidx:status", "voidx:approval"];
const VOIDX_CALLS = [
  "voidx:state",
  "voidx:setTier",
  "voidx:setThinkingDepth",
  "voidx:run",
  "voidx:stop",
  "voidx:providerSave",
  "voidx:providerDelete",
  "voidx:providerToggle",
  "voidx:providerTest",
  "voidx:providerFetchModels",
  "voidx:sttTranscribe",
  "voidx:promptSave",
  "voidx:promptReset",
  "voidx:sttHintSave",
  "voidx:sttHintReset",
  "voidx:impList",
  "voidx:impRead",
  "voidx:impSave",
  "voidx:impDelete",
  "voidx:tempList",
  "voidx:tempResume",
  "voidx:browserStatus",
  "voidx:browserRestart",
  "voidx:browserClose",
  "voidx:browserOpen",
  "voidx:browserPreview",
  "voidx:browserSetVisible",
  "voidx:setWebSearch",
  "voidx:webSearch",
  "voidx:openExternal",
  "voidx:workflowSave",
  "voidx:workflowDelete",
  "voidx:auditRecent",
  "voidx:readiness",
  "voidx:appNotesList",
  "voidx:appNotesSave",
  "voidx:appNotesRemove",
  "voidx:approvalReply",
];

contextBridge.exposeInMainWorld("voidx", {
  on: (name, fn) => {
    if (VOIDX_EVENTS.includes(name)) ipc.on(name, (_, ...args) => fn(...args));
  },
  invoke: (name, ...args) => {
    if (VOIDX_CALLS.includes(name)) return ipc.invoke(name, ...args);
    return Promise.reject(Error(`Disallowed VOID-X IPC channel: ${name}`));
  },
});
