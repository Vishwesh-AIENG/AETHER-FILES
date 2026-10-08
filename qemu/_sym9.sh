SM=/root/gki-src/out/System.map
grep -iE 'el0t_64_sync|el0t_64_irq|vectors$' $SM | head
