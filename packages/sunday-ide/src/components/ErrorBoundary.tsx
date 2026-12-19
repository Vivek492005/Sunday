/**
 * Keeps one broken part of the window from blanking all of Sunday. Without
 * it, an error thrown while React draws (or in an effect) unmounts the whole
 * app and leaves an empty window. With it, only that part shows a short
 * message with Try again and Reload.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** What this part is called in the message, e.g. "The editor". */
  area: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[${this.props.area}] stopped:`, error, info.componentStack ?? '');
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="sunday-crash" role="alert">
        <div className="sunday-crash-title">{this.props.area} hit a problem.</div>
        <div className="sunday-crash-detail">{error.message || String(error)}</div>
        <div className="sunday-crash-actions">
          <button type="button" className="sunday-btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" className="sunday-btn ghost" onClick={() => window.location.reload()}>
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
