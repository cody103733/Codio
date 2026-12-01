// If a page throws while drawing, React would drop the whole app and leave an empty grey window. This keeps the app
// alive: it shows a short message with a way back, and tries again as soon as you go somewhere else.
import React from 'react';
import { useLocation, useNavigate } from 'react-router';

type Props = { where: string, onHome: () => void, onBack: () => void, children: React.ReactNode };
type State = { error: Error | null, where: string };

class Boundary extends React.Component<Props, State> {
    state: State = { error: null, where: this.props.where };
    static getDerivedStateFromError(error: Error) { return { error }; }
    static getDerivedStateFromProps(props: Props, state: State) {
        return props.where !== state.where ? { error: null, where: props.where } : null;
    }
    componentDidCatch(error: Error) { console.error('Codio page error', error); }
    render() {
        if (!this.state.error) return this.props.children;
        const button: React.CSSProperties = { fontSize: 17, fontWeight: 700, borderRadius: 10, height: 46, padding: '0 22px', border: 'none', cursor: 'pointer', margin: '0 6px' };
        return (
            <div style={{ position: 'fixed', inset: 0, background: '#000', color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontFamily: 'inherit' }}>
                <div style={{ fontSize: 28, fontWeight: 700 }}>This page hit a problem</div>
                <div style={{ fontSize: 16, color: '#ABABAB', marginTop: 10, maxWidth: 520 }}>{String(this.state.error.message || this.state.error)}</div>
                <div style={{ marginTop: 26 }}>
                    <button style={{ ...button, background: '#2C2C2E', color: '#fff' }} onClick={this.props.onBack}>Back</button>
                    <button style={{ ...button, background: '#E50914', color: '#fff' }} onClick={this.props.onHome}>Home</button>
                </div>
            </div>
        );
    }
}

const PageError = ({ children }: { children: React.ReactNode }) => {
    const location = useLocation();
    const navigate = useNavigate();
    return (
        <Boundary where={location.pathname + location.search} onHome={() => navigate('/')} onBack={() => navigate(-1)}>
            {children}
        </Boundary>
    );
};

export default PageError;
