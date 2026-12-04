import { Component } from 'react';

// Keeps one broken screen or widget from taking the whole app down. A render error inside it shows a small card with "Reload Screen" (a full page reload
// that also clears a stale build) and "Try again" (renders the children once more). `resetKey` (the path, for route outlets) clears the error when the
// person navigates elsewhere. The error is passed to Sentry when it is loaded, never shown to the person.
export default class ScreenBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
    this.retry = this.retry.bind(this);
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    try {
      // eslint-disable-next-line no-console
      console.error('ScreenBoundary caught', error, info && info.componentStack);
      if (window.Sentry && window.Sentry.captureException) window.Sentry.captureException(error);
    } catch { /* reporting must never throw */ }
  }

  componentDidUpdate(prev) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  retry() {
    this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { label = 'This part of the screen', compact = false } = this.props;
    return (
      <div className="card center-block screen-boundary" role="alert" style={{ textAlign: 'center', ...(compact ? {} : { margin: '24px auto', maxWidth: 440 }) }}>
        <h2 style={{ fontSize: 18, margin: '0 0 6px' }}>{label} could not be shown</h2>
        <p className="muted" style={{ margin: '0 0 14px' }}>Something unexpected happened. Your data is safe.</p>
        <div className="row" style={{ gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => window.location.reload()}>Reload Screen</button>
          <button type="button" className="btn ghost" onClick={this.retry}>Try again</button>
        </div>
      </div>
    );
  }
}
