// While a video starts: the title's logo fills in from left to right (or Codio's mark when there is no logo).

import React, { forwardRef, useMemo, useState } from 'react';
import classNames from 'classnames';
import codioMark from '@assets/images/codio_symbol.png';
import styles from './Buffering.less';

type Props = {
    className: string,
    logo: string,
    progress: number,
};

const Logo = ({ className, style, src }: { className: string, style?: React.CSSProperties, src: string }) => {
    const [failed, setFailed] = useState(false);
    return <img className={className} style={style} src={!src || failed ? codioMark : src} alt={''} onError={() => setFailed(true)} />;
};

const Buffering = forwardRef<HTMLDivElement, Props>(({ className, logo, progress }, ref) => {
    const style = useMemo(() => {
        return {
            clipPath: `inset(0 ${100 - progress}% 0 0)`,
        };
    }, [progress]);

    return (
        <div ref={ref} className={classNames(className, styles['buffering'])}>
            <Logo className={styles['logo']} style={style} src={logo} />
            <Logo className={classNames(styles['logo'], styles['background'])} src={logo} />
        </div>
    );
});

export default Buffering;
