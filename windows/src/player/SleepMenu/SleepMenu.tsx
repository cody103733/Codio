// The sleep timer menu in the player: Off, 15 to 90 minutes, or the end of this episode (or movie).
// The timer itself is shared with music (routes/Codio/sleepTimer.ts).

import React from 'react';
import classnames from 'classnames';
import styles from './SleepMenu.less';
import { chosen, minutesLeft, pick, sleepChoices, useSleepTimer } from 'codio/routes/Codio/sleepTimer';

type Props = {
    className?: string,
    endWord: string,
    onPicked: () => void,
};

const SleepMenu = ({ className, endWord, onPicked }: Props) => {
    useSleepTimer();
    const picked = chosen();
    const left = minutesLeft();
    const onMouseDown = React.useCallback((event: React.MouseEvent) => {
        (event.nativeEvent as any).sleepMenuClosePrevented = true;
    }, []);
    return (
        <div className={classnames(className, styles['sleep-menu'])} onMouseDown={onMouseDown}>
            <div className={styles['title']}>Sleep timer</div>
            {left > 0 ? <div className={styles['left']}>{`Stops in ${left} min`}</div> : null}
            <div className={styles['list']}>
                {sleepChoices(endWord).map((label, i) => (
                    <button
                        key={label}
                        className={classnames(styles['choice'], { [styles['picked']]: i === picked })}
                        onClick={() => { pick(i, 'video'); onPicked(); }}
                    >
                        <span className={styles['check']}>{i === picked ? '✓' : ''}</span>{label}
                    </button>
                ))}
            </div>
        </div>
    );
};

export default SleepMenu;
