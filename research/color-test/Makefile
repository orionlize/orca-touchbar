CFLAGS ?= -O2 -Wall -Wextra
PKGS := libdrm cairo pangocairo

tb-color-test: tb-color-test.c
	$(CC) $(CFLAGS) -o $@ $< $(shell pkg-config --cflags --libs $(PKGS)) -lm

preview: tb-color-test
	mkdir -p preview && ./tb-color-test --png preview

clean:
	rm -rf tb-color-test preview

.PHONY: preview clean
