import styles from "./ui-lib.module.scss";
import ConfirmIcon from "../icons/confirm.svg";
import CancelIcon from "../icons/cancel.svg";

import { CSSProperties, useState } from "react";
import { createRoot } from "react-dom/client";
import Image from "next/image";

import Locale from "../locales";

import { IconButton } from "./button";
import { Modal, Toast, ToastProps } from "./ui-lib-components";
import { PromptInput } from "./ui-lib-prompt-input";

export function showModal(props: {
  title: string | JSX.Element;
  children?: any;
  actions?: JSX.Element[];
  defaultMax?: boolean;
  footer?: React.ReactNode;
  onClose?: () => void;
}) {
  const div = document.createElement("div");
  div.className = "modal-mask";
  document.body.appendChild(div);

  const root = createRoot(div);
  const closeModal = () => {
    props.onClose?.();
    root.unmount();
    div.remove();
  };

  div.onclick = (e) => {
    if (e.target === div) {
      closeModal();
    }
  };

  root.render(<Modal {...props} onClose={closeModal}></Modal>);
}

export function showToast(
  content: string,
  action?: ToastProps["action"],
  delay = 3000,
) {
  const div = document.createElement("div");
  div.className = styles.show;
  document.body.appendChild(div);

  const root = createRoot(div);
  const close = () => {
    div.classList.add(styles.hide);

    setTimeout(() => {
      root.unmount();
      div.remove();
    }, 300);
  };

  setTimeout(() => {
    close();
  }, delay);

  root.render(<Toast content={content} action={action} onClose={close} />);
}

export function showConfirm(content: any) {
  const div = document.createElement("div");
  div.className = "modal-mask";
  document.body.appendChild(div);

  const root = createRoot(div);
  const closeModal = () => {
    root.unmount();
    div.remove();
  };

  return new Promise<boolean>((resolve) => {
    root.render(
      <Modal
        title={Locale.UI.Confirm}
        actions={[
          <IconButton
            key="cancel"
            text={Locale.UI.Cancel}
            onClick={() => {
              resolve(false);
              closeModal();
            }}
            icon={<CancelIcon />}
            tabIndex={0}
            bordered
            shadow
          ></IconButton>,
          <IconButton
            key="confirm"
            text={Locale.UI.Confirm}
            type="primary"
            onClick={() => {
              resolve(true);
              closeModal();
            }}
            icon={<ConfirmIcon />}
            tabIndex={0}
            bordered
            shadow
          ></IconButton>,
        ]}
        onClose={closeModal}
      >
        {content}
      </Modal>,
    );
  });
}

export function showPrompt(
  content: any,
  value = "",
  rows = 3,
  options?: { ariaLabel?: string },
) {
  const div = document.createElement("div");
  div.className = "modal-mask";
  document.body.appendChild(div);

  const root = createRoot(div);
  const closeModal = () => {
    root.unmount();
    div.remove();
  };

  return new Promise<string>((resolve) => {
    function PromptDialog() {
      const [userInput, setUserInput] = useState(value);
      return (
        <Modal
          title={content}
          actions={[
            <IconButton
              key="cancel"
              text={Locale.UI.Cancel}
              onClick={() => {
                closeModal();
              }}
              icon={<CancelIcon />}
              bordered
              shadow
              tabIndex={0}
            ></IconButton>,
            <IconButton
              key="confirm"
              text={Locale.UI.Confirm}
              type="primary"
              onClick={() => {
                resolve(userInput);
                closeModal();
              }}
              icon={<ConfirmIcon />}
              bordered
              shadow
              tabIndex={0}
            ></IconButton>,
          ]}
          onClose={closeModal}
        >
          <PromptInput
            onChange={setUserInput}
            value={userInput}
            rows={rows}
            ariaLabel={options?.ariaLabel}
          ></PromptInput>
        </Modal>
      );
    }

    root.render(<PromptDialog />);
  });
}

export function showImageModal(
  img: string,
  defaultMax?: boolean,
  style?: CSSProperties,
  boxStyle?: CSSProperties,
) {
  showModal({
    title: Locale.Export.Image.Modal,
    defaultMax: defaultMax,
    children: (
      <div style={{ display: "flex", justifyContent: "center", ...boxStyle }}>
        <Image
          unoptimized
          src={img}
          alt="preview"
          width={1024}
          height={768}
          style={
            style ?? {
              maxWidth: "100%",
            }
          }
        />
      </div>
    ),
  });
}
