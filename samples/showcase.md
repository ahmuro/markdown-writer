# Image filters

It's important to remember that to improve **segmentation** and *recognition* in images, a preprocessing stage applies operations and transformations to the image.

## Spatial filtering

We can represent **images** in the frequency domain and modify them there. This kind of filter changes each pixel based on the values of its neighbouring pixels.
Given an image $A(x, y)$, applying a transformation gives an image $B(x, y)$, written as:

$$
B(x,y) = T\big(A(x,y)\big)
$$

![Sunset over the sea|560](assets/sunset.png)

### Convolution

A discrete 2D convolution with a kernel $k$ of size $(2a+1)\times(2b+1)$:

$$
g(x,y) = \sum_{s=-a}^{a}\sum_{t=-b}^{b} k(s,t)\, f(x-s,\, y-t)
$$

Common kernels:

| Kernel   | Purpose          | Size |
| -------- | ---------------- | ---: |
| Box      | Smoothing        |  3×3 |
| Gaussian | Noise reduction  |  5×5 |
| Sobel    | Edge detection   |  3×3 |

> Filters in the frequency domain are often faster for **large** kernels, thanks to the FFT: $\mathcal{O}(n \log n)$ instead of $\mathcal{O}(n^2)$.

> [!tip] Separable kernels
> A Gaussian kernel is **separable**: two 1D passes cost $\mathcal{O}(2k)$ per pixel instead of $\mathcal{O}(k^2)$.

> [!warning]- Border handling
> Pixels near the edge are missing neighbours. Pad with `BORDER_REFLECT` rather than zeros, or the borders darken.

## Pipeline

```mermaid
flowchart LR
    A[Raw image] --> B(Denoise)
    B --> C{Edges?}
    C -->|Yes| D[Sobel]
    C -->|No| E[Threshold]
    D --> F[Segmentation]
    E --> F
```

## Checklist

- [x] Load the image
- [ ] Apply a Gaussian blur
    - [ ] Try $\sigma = 1.4$
    - [ ] Try $\sigma = 2.0$
- [ ] Detect edges

1. First, ==highlight== the region of interest
2. Then run `cv2.filter2D` on it
3. Finally, ~~guess~~ measure the result

## Code

```python
import cv2
import numpy as np

kernel = np.ones((3, 3), np.float32) / 9
smoothed = cv2.filter2D(image, -1, kernel)
```

## HTML table

<table>
  <thead>
    <tr><th>Filter</th><th>Linear</th><th>Notes</th></tr>
  </thead>
  <tbody>
    <tr><td>Mean</td><td>✔</td><td>Fast, blurs edges</td></tr>
    <tr><td>Median</td><td>✘</td><td>Great for salt-and-pepper noise</td></tr>
  </tbody>
</table>

---

Read more on [Wikipedia](https://en.wikipedia.org/wiki/Kernel_(image_processing)) or at <https://docs.opencv.org>.[^1]

[^1]: OpenCV documentation, *Image Filtering* chapter.
