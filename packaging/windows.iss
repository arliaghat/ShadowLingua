#define AppName "ShadowLingua Caption Companion"
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{B3927502-9C4C-4A74-9E74-7EA9C2B6A984}
AppName={#AppName}
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\ShadowLingua
PrivilegesRequired=lowest
OutputDir=..\release
OutputBaseFilename=ShadowLinguaCompanion-windows-x64-setup
ArchitecturesInstallIn64BitMode=x64
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\ShadowLinguaCompanion.exe

[Files]
Source: "..\dist\ShadowLinguaCompanion.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userstartup}\ShadowLingua Caption Companion"; Filename: "{app}\ShadowLinguaCompanion.exe"; WorkingDir: "{app}"; Flags: runminimized

[Run]
Filename: "{app}\ShadowLinguaCompanion.exe"; Description: "Start the caption companion"; Flags: postinstall nowait skipifsilent
