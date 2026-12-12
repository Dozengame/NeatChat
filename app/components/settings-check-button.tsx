import { useMemo, useState, useEffect, useRef } from "react";
import CloudFailIcon from "../icons/cloud-fail.svg";
import CloudSuccessIcon from "../icons/cloud-success.svg";
import ConnectionIcon from "../icons/connection.svg";
import LoadingIcon from "../icons/three-dots.svg";
import Locale from "../locales";
import { useSyncStore } from "../store/sync";
import { IconButton } from "./button";

export function CheckButton() {
  const syncStore = useSyncStore();

  const couldCheck = useMemo(() => {
    return syncStore.cloudSync();
  }, [syncStore]);

  const [checkState, setCheckState] = useState<
    "none" | "checking" | "success" | "failed"
  >("none");

  const revision = useRef(0);
  useEffect(() => {
    revision.current++;
    setCheckState("none");
  }, [syncStore.lastUpdateTime]);
  async function check() {
    const id = ++revision.current;
    setCheckState("checking");
    try {
      const valid = await syncStore.check();
      if (revision.current === id) setCheckState(valid ? "success" : "failed");
    } catch {
      if (revision.current === id) setCheckState("failed");
    }
  }

  if (!couldCheck) return null;

  return (
    <>
      <IconButton
        text={Locale.Settings.Sync.Config.Modal.Check}
        bordered
        onClick={check}
        disabled={checkState === "checking"}
        icon={
          checkState === "none" ? (
            <ConnectionIcon />
          ) : checkState === "checking" ? (
            <LoadingIcon />
          ) : checkState === "success" ? (
            <CloudSuccessIcon />
          ) : checkState === "failed" ? (
            <CloudFailIcon />
          ) : (
            <ConnectionIcon />
          )
        }
      />
      {checkState === "success" && (
        <span role="status">{Locale.Settings.Sync.Checked}</span>
      )}
      {checkState === "failed" && (
        <span role="alert">{Locale.Settings.Sync.CheckFailed}</span>
      )}
    </>
  );
}
