costumes "assets/dot.svg" as "dot";

onflag {
    goto 100, -110;
    show;
    forever {
        say status & " | games " & episodes & " | W " & win_pct & "% L " & loss_pct & "% D " & draw_pct & "%";
    }
}
