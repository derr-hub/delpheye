import { useTranslation } from "react-i18next";
import { Usb } from "lucide-react";
import { useDisk } from "../lib/disk";
import { whoHolds } from "../lib/eyeBrain";

/**
 * USB sticks and other removable drives, each with "Who is holding it?" (1.1): when Windows will not eject a
 * stick ("the device is in use"), the Eye names the programs holding it and offers to close them.
 */
export function UsbHolders() {
  const { t } = useTranslation();
  const drives = useDisk((s) => s.drives).filter((d) => d.removable);
  if (!drives.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-4 py-3 text-[0.8125rem]" data-testid="usb-holders">
      <Usb size={15} className="text-accent" />
      <span className="text-muted">{t("disk.usb.lead")}</span>
      {drives.map((d) => (
        <button key={d.mount} onClick={() => void whoHolds(d.mount)} className="rounded-lg border border-line px-2.5 py-1 hover:bg-raised">
          <span className="num font-medium">{d.mount.replace(/\\$/, "")}</span> · {t("disk.usb.who")}
        </button>
      ))}
    </div>
  );
}
