/* Prüft: nach Störbytes und falschen Längenangaben werden alle folgenden Rahmen gefunden */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../app/proto.h"
int main(void){
  static proto_parser p; proto_frame f; uint8_t fr[64]; size_t n; int got=0, sent=0, i, k;
  proto_parser_init(&p); srand(7);
  for (k=0;k<20000;k++){
    if (rand()%10==0){ /* Störung: zufällige Bytes, oft mit Sync und großer Länge */
      uint8_t junk[]={0xA5,0x5A,0x21,0x00,(uint8_t)rand(),(uint8_t)(rand()%0x41)}; int m=1+rand()%6;
      for(i=0;i<m;i++) if(proto_feed(&p,junk[i],&f)) got++;
    }
    uint8_t pl[3]={(uint8_t)k,1,2}; n=proto_build(fr,0x20,(uint8_t)k,pl,(uint16_t)(rand()%4));
    sent++;
    for(i=0;i<(int)n;i++) if(proto_feed(&p,fr[i],&f)) got++;
    while (proto_idle(&p,&f)) got++; /* Pause: PC wartet auf die Bestätigung */
  }
  /* Nachlauf, damit evtl. im Puffer liegende Rahmen noch geliefert werden */
  for(i=0;i<200;i++){ n=proto_build(fr,0x22,0,NULL,0); for(size_t j=0;j<n;j++) if(proto_feed(&p,fr[j],&f)) got++; sent++; }
  printf("gesendet %d, erkannt %d\n", sent, got);
  return 0;
}
