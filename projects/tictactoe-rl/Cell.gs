costumes "assets/blank.svg" as "blank", "assets/x.svg" as "X", "assets/o.svg" as "O";

var idx = 0;

onflag {
    hide;
    idx = 1;
    repeat 9 {
        clone;
        idx += 1;
    }
}

onclone {
    goto -190 + (idx - 1) % 3 * 100, 100 - floor((idx - 1) / 3) * 100;
    show;
    forever {
        switch_costume board[idx] + 1;
    }
}

onclick {
    click = idx;
    broadcast "human_move";
}
