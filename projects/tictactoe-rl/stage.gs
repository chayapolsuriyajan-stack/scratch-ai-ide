# Tic-tac-toe REINFORCE agent (X, moves first). Tabular softmax policy over theta[state*9 + cell].
# Training is batched: play `batch` episodes with a frozen policy, then apply the mean gradient.
# `gpu_train_batch` is plain Scratch; the Scratch AI IDE swaps in a WebGPU kernel with identical semantics.

costumes "assets/bg.svg" as "bg";

var alpha = 300;          # step size applied to the batch-mean gradient
var batch = 1024;         # episodes per update
var batches = 40;         # updates per TRAIN press
var opp_mode = 2;         # 0 random, 1 smart (win/block), 2 mixed (coin flip per game)
var baseline = 0;
var episodes = 0;
var win_pct = 0;
var loss_pct = 0;
var draw_pct = 0;
var accel = 0;           # set to "GPU" by the IDE accelerator when it handles a batch, else "blocks"
var status = 0;
var busy = 0;
var turn = 0;
var click = 0;
var s = 0;
var act = 0;
var winner = 0;
var moves = 0;
var smart = 0;
var bw = 0;
var bl = 0;
var bd = 0;
var gsum = 0;

list board;
list pow3;
list lines;
list probs;
list traj_s;
list traj_a;
list upd_i;
list upd_d;
list theta;

proc init_theta {
    delete theta;
    repeat 177147 {
        add 0 to theta;
    }
}

proc reset_board {
    local i = 1;
    repeat 9 {
        board[i] = 0;
        i += 1;
    }
    moves = 0;
    winner = 0;
}

proc calc_state {
    s = 0;
    local i = 1;
    repeat 9 {
        s += board[i] * pow3[i];
        i += 1;
    }
}

proc calc_probs {
    local sum = 0;
    local j = 1;
    repeat 9 {
        if floor(s / pow3[j]) % 3 == 0 {
            local pe = antiln(theta[s * 9 + j]);
            probs[j] = pe;
            sum += pe;
        } else {
            probs[j] = 0;
        }
        j += 1;
    }
    j = 1;
    repeat 9 {
        probs[j] /= sum;
        j += 1;
    }
}

proc sample_action {
    local r = random(1, 10000) / 10000;
    local cum = 0;
    local last = 0;
    act = 0;
    local m = 1;
    repeat 9 {
        if probs[m] > 0 {
            last = m;
            cum += probs[m];
            if act == 0 and r < cum {
                act = m;
            }
        }
        m += 1;
    }
    if act == 0 {
        act = last;
    }
}

proc check_winner {
    winner = 0;
    local k = 0;
    repeat 8 {
        local v = board[lines[k * 3 + 1]];
        if v != 0 and board[lines[k * 3 + 2]] == v and board[lines[k * 3 + 3]] == v {
            winner = v;
        }
        k += 1;
    }
    if winner == 0 and moves == 9 {
        winner = 3;
    }
}

# act = empty cell that completes a line for `who`, else 0 (first line in table order)
proc find_line who {
    act = 0;
    local k = 0;
    repeat 8 {
        if act == 0 {
            local a1 = lines[k * 3 + 1];
            local a2 = lines[k * 3 + 2];
            local a3 = lines[k * 3 + 3];
            if board[a1] == $who and board[a2] == $who and board[a3] == 0 {
                act = a3;
            } elif board[a1] == $who and board[a3] == $who and board[a2] == 0 {
                act = a2;
            } elif board[a2] == $who and board[a3] == $who and board[a1] == 0 {
                act = a1;
            }
        }
        k += 1;
    }
}

proc opp_move {
    act = 0;
    if smart == 1 {
        find_line 2;
        if act == 0 {
            find_line 1;
        }
    }
    if act == 0 {
        act = random(1, 9);
        until board[act] == 0 {
            act = random(1, 9);
        }
    }
    board[act] = 2;
    moves += 1;
}

proc play_episode {
    reset_board;
    delete traj_s;
    delete traj_a;
    if opp_mode == 2 {
        smart = random(0, 1);
    } else {
        smart = opp_mode;
    }
    until winner != 0 {
        calc_state;
        calc_probs;
        sample_action;
        add s to traj_s;
        add act to traj_a;
        board[act] = 1;
        moves += 1;
        check_winner;
        if winner == 0 {
            opp_move;
            check_winner;
        }
    }
    local g = 0;
    if winner == 1 {
        g = 1;
        bw += 1;
    } elif winner == 2 {
        g = -1;
        bl += 1;
    } else {
        bd += 1;
    }
    gsum += g;
    local adv = g - baseline;
    local t = 1;
    repeat length(traj_s) {
        s = traj_s[t];
        local a = traj_a[t];
        calc_probs;
        local u = 1;
        repeat 9 {
            if probs[u] > 0 {
                add s * 9 + u to upd_i;
                if u == a {
                    add adv * (1 - probs[u]) to upd_d;
                } else {
                    add adv * (0 - probs[u]) to upd_d;
                }
            }
            u += 1;
        }
        t += 1;
    }
}

# Hook point: the Scratch AI IDE runs this on the GPU when WebGPU is available.
proc gpu_train_batch n {
    accel = "blocks";
    bw = 0;
    bl = 0;
    bd = 0;
    gsum = 0;
    delete upd_i;
    delete upd_d;
    repeat $n {
        play_episode;
    }
    local q = 1;
    repeat length(upd_i) {
        theta[upd_i[q]] += alpha * upd_d[q] / $n;
        q += 1;
    }
    delete upd_i;
    delete upd_d;
    baseline += 0.1 * (gsum / $n - baseline);
}

proc agent_move {
    calc_state;
    calc_probs;
    local best = 0;
    local bestp = 0;
    local m = 1;
    repeat 9 {
        if probs[m] > bestp {
            bestp = probs[m];
            best = m;
        }
        m += 1;
    }
    board[best] = 1;
    moves += 1;
    check_winner;
}

proc your_turn {
    if winner == 0 {
        turn = 2;
        status = "Your turn (O)";
    } else {
        turn = 0;
        if winner == 1 {
            status = "AI wins";
        } elif winner == 2 {
            status = "You win!";
        } else {
            status = "Draw";
        }
    }
}

proc setup_tables {
    delete pow3;
    local p = 1;
    repeat 9 {
        add p to pow3;
        p *= 3;
    }
    delete lines;
    add 1 to lines; add 2 to lines; add 3 to lines;
    add 4 to lines; add 5 to lines; add 6 to lines;
    add 7 to lines; add 8 to lines; add 9 to lines;
    add 1 to lines; add 4 to lines; add 7 to lines;
    add 2 to lines; add 5 to lines; add 8 to lines;
    add 3 to lines; add 6 to lines; add 9 to lines;
    add 1 to lines; add 5 to lines; add 9 to lines;
    add 3 to lines; add 5 to lines; add 7 to lines;
    delete board;
    delete probs;
    repeat 9 {
        add 0 to board;
        add 0 to probs;
    }
}

onflag {
    busy = 0;
    turn = 0;
    accel = "blocks";
    status = "Setting up";
    setup_tables;
    if length(theta) != 177147 {
        init_theta;
    }
    status = "Press TRAIN";
}

on "train" {
    if busy == 0 {
        busy = 1;
        turn = 0;
        if length(theta) != 177147 {
            init_theta;
        }
        repeat batches {
            gpu_train_batch batch;
            episodes += batch;
            win_pct = round(bw / batch * 1000) / 10;
            loss_pct = round(bl / batch * 1000) / 10;
            draw_pct = round(bd / batch * 1000) / 10;
            status = "Training (" & accel & ")";
        }
        status = "Trained! Press PLAY";
        busy = 0;
    }
}

on "reset" {
    if busy == 0 {
        init_theta;
        episodes = 0;
        baseline = 0;
        win_pct = 0;
        loss_pct = 0;
        draw_pct = 0;
        status = "Brain wiped. Press TRAIN";
    }
}

on "play" {
    if busy == 0 {
        reset_board;
        agent_move;
        your_turn;
    }
}

on "human_move" {
    if turn == 2 and board[click] == 0 {
        turn = 0;
        board[click] = 2;
        moves += 1;
        check_winner;
        if winner == 0 {
            agent_move;
        }
        your_turn;
    }
}
