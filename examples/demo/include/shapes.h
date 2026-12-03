#ifndef SHAPES_H
#define SHAPES_H

class Shape {
public:
  virtual ~Shape() = default;
  virtual double area() const = 0; // pure virtual
  void describe() const;
};

class Circle : public Shape {
  double r;

public:
  explicit Circle(double radius);
  double area() const override;
};

class Square : public Shape {
  double side;

public:
  explicit Square(double s);
  double area() const override;
};

double total_area(Shape *s);

#endif
