/** Pede ao main para (des)ignorar o mouse na janela do overlay. */
export function setInteractive(interactive: boolean): void {
  void window.absolem.overlaySetInteractive(interactive)
}
