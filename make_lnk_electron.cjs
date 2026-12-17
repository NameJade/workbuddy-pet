// 用 Electron 原生 API 生成桌面快捷方式（一次性工具）
const { app, shell } = require('electron');
const path = require('node:path');
const os = require('node:os');

const PET = path.join(os.homedir(), 'WorkBuddy', '2026-12-14-18-51-33', 'wb-pet');
const OUT = path.join(os.homedir(), 'Desktop', 'WorkBuddy桌宠.lnk');

app.whenReady().then(() => {
  const opts = {
    target: path.join(PET, 'runtime', 'electron.exe'),
    cwd: PET,
    args: '"' + path.join(PET, 'app') + '"',
    icon: 'D:\\Program Files\\WorkBuddy\\versions\\5.13.1\\WorkBuddy-app.exe',
    iconIndex: 0,
    description: 'WorkBuddy DeskPet',
    appUserModelId: 'wb-pet',
  };
  const ok = shell.writeShortcutLink(OUT, 'replace', opts);
  console.log('writeShortcutLink ->', ok, OUT);
  app.exit(ok ? 0 : 1);
});
