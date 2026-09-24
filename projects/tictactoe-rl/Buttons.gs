costumes "assets/train.svg" as "train", "assets/play.svg" as "play", "assets/reset.svg" as "reset",
         "assets/opp_random.svg" as "opp_random", "assets/opp_smart.svg" as "opp_smart", "assets/opp_mixed.svg" as "opp_mixed";

var role = 0;   # 1 train, 2 play, 3 reset, 4 opponent toggle

onflag {
    hide;
    role = 1;
    repeat 4 {
        clone;
        role += 1;
    }
}

onclone {
    goto 150, 160 - role * 45;
    switch_costume role;
    show;
    if role == 4 {
        forever {
            switch_costume opp_mode + 4;
        }
    }
}

onclick {
    if role == 1 {
        broadcast "train";
    } elif role == 2 {
        broadcast "play";
    } elif role == 3 {
        broadcast "reset";
    } elif role == 4 and busy == 0 {
        opp_mode = (opp_mode + 1) % 3;
    }
}
