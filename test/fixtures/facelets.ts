export const checkoutBeanPath = "store/src/main/java/orders/Checkout.java";
export const checkoutViewPath = "store/src/main/webapp/orders/checkout.xhtml";

export const checkoutBeanSource = `package orders;
import jakarta.inject.Named;

@Named("checkout")
public class Checkout {
    private String email;
    public String getEmail() {
        return email;
    }

    public void setEmail(String email) {
        this.email = email;
    }
}
`;

export const checkoutViewSource = `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:h="jakarta.faces.html">
  <h:inputText value="#{checkout.email}"/>
</html>
`;
