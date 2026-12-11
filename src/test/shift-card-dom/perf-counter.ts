/**
 * Render counting for the shift-card perf bench (planner-perf.bench.test.tsx).
 */
import React from 'react';

type Memoised<P> = React.MemoExoticComponent<React.ComponentType<P>> & {
    type: React.FC<P>;
    compare: ((a: Readonly<P>, b: Readonly<P>) => boolean) | null;
};

/**
 * Rebuild a `React.memo` component so `onRender` fires each time its body runs.
 * The count sits INSIDE the memo boundary, with the original `compare`, so a
 * bail-out is not counted.
 */
export function countedMemo<P extends object>(component: unknown, onRender: () => void): React.MemoExoticComponent<React.FC<P>> {
    const memo = component as Memoised<P>;
    const Inner = memo.type;
    function Counted(props: P) {
        onRender();
        return Inner(props);
    }
    return React.memo(Counted, memo.compare ?? undefined);
}
