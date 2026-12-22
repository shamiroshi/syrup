import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { failed: boolean };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Keep the public site usable without exposing internals.
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="empty">
          Something went wrong while loading this page. Refresh to try again.
        </div>
      );
    }
    return this.props.children;
  }
}
