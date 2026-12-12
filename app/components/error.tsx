"use client";

import React from "react";
import { IconButton } from "./button";
import ResetIcon from "../icons/reload.svg";
import Locale from "../locales";
import { showConfirm } from "./ui-lib-actions";
import { useSyncStore } from "../store/sync";
import { useChatStore } from "../store/chat";

interface IErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  info: React.ErrorInfo | null;
}

export class ErrorBoundary extends React.Component<any, IErrorBoundaryState> {
  constructor(props: any) {
    super(props);
    this.state = { hasError: false, error: null, info: null };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Update state with error details
    this.setState({ hasError: true, error, info });
  }

  async clearAndSaveData() {
    const complete = await useSyncStore.getState().export();
    if (
      complete &&
      (await showConfirm(Locale.Settings.Sync.ClearAfterExport))
    ) {
      await useChatStore.getState().clearAllData();
    }
  }

  render() {
    if (this.state.hasError) {
      // Render error message
      return (
        <div className="error">
          <h2 className="error-title">Oops, something went wrong!</h2>
          <pre className="error-details">
            <code>{this.state.error?.toString()}</code>
            <code>{this.state.info?.componentStack}</code>
          </pre>

          <div className="error-actions">
            <IconButton
              className="error-action-button"
              icon={<ResetIcon />}
              text={Locale.Settings.Danger.Clear.Title}
              onClick={() => void this.clearAndSaveData()}
              bordered
            />
          </div>
        </div>
      );
    }
    // if no error occurred, render children
    return this.props.children;
  }
}
