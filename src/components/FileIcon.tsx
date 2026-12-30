import React, { useSyncExternalStore } from "react";
import { getScheme, subscribeScheme, useIconUrl } from "../extensions/icons";
import { resolveSetiIcon } from "./setiIcons";

interface FileIconProps {
  filename?: string;
  extension?: string;
  size?: number;
  className?: string;
}

/** File icon: installed extension icon theme when active, otherwise bundled MIT VS Code Seti theme. */
export const FileIcon: React.FC<FileIconProps> = (props) => {
  const name = props.filename ?? (props.extension ? `file.${props.extension}` : "");
  const url = useIconUrl(name, "file");
  const scheme = useSyncExternalStore(subscribeScheme, getScheme, () => "dark");
  const size = props.size ?? 16;
  if (url) {
    return (
      <img
        src={url}
        width={size}
        height={size}
        alt=""
        draggable={false}
        className={`file-icon-img ${props.className ?? ""}`}
      />
    );
  }
  const glyph = resolveSetiIcon(name, scheme === "light");
  return (
    <span
      className={`seti-icon ${props.className ?? ""}`}
      style={{ color: glyph.color, fontSize: Math.round(size * 1.25), width: size, height: size }}
      aria-hidden="true"
    >
      {glyph.char}
    </span>
  );
};

/** Folder icon: only rendered when an extension icon theme defines one (Seti stays clean like VS Code). */
export function FolderIcon({ name, open, size = 15 }: { name: string; open: boolean; size?: number }) {
  const url = useIconUrl(name, "folder", open);
  if (url) {
    return <img src={url} width={size} height={size} alt="" draggable={false} className="file-icon-img" />;
  }
  return null;
}
